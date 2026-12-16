// §5.3. Mount the same lane as the authority fixture without opening a listener.
import { expect, spyOn, test } from "bun:test";
import type { LiveSelection, StockTraceRecord, StreamPiece, TrustedRunScope } from "rp-harness/contract";
import { gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { bodyProblem, readQuery, RouteError, shape } from "../../src/app/routes";
import { createClient, replyOf } from "../../src/ui/client";
import { browserDeps, readBatch, type LiveUpdate, type Road } from "../../src/ui/roads";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { watchChat, watchRun, watchTurn } from "../../src/ui/live-watch";
import { watchJob, type JobWatched } from "../../src/ui/job-watch";
import { commandSource } from "../../src/ui/board/command-source";
import { Steering } from "../../src/ui/board/steer";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { handTimers } from "../ui/kept/bed";
import { openPage, PageElement } from "../ui/kept/dom";
import { PageFor } from "../../src/ui/frame";
import { commandWords } from "../../src/ui/board/command-words";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { readBoardReader, useReaderBoard } from "../../src/ui/board/reader";
import { menuOf } from "../../src/ui/board/command-menu";
import { boardOf } from "../../src/ui/board/model";
import type { BoardWatch } from "../../src/ui/board/watch";
import { isRecord } from "../../src/shared/json";
import { boardLifecycle } from "../../src/turn/board/active";
import type { App } from "../../src/app";
import { takeFolderLock } from "../../src/app/data-folder";
import { createRetainedThread } from "../../src/turn/retention-creator";
import { words } from "../../src/ui/board/desktop-words";
import { hashOf, routeOfHash } from "../../src/ui/web";
import { LIVE_JOBS } from "../../src/shared/api";
import { compose } from "../../src/app/compose";
import { bindAuthority, type Admission, type AuthorityMount, type Original } from "../../src/turn/authority";
import type { RunObservation } from "../../src/turn/board/observations";
import { controls } from "../../src/turn/board/choices";
import type { Run } from "../../src/turn/runs";
import { steerPlan } from "../../src/turn/steer";
import { traceScope } from "../../src/turn/trace-projection";
import { digest, same } from "../../src/turn/evidence/scope";
import { makeBed, OWNER, type Bed } from "../app/helpers";
import { jobRecord, TURN, turnRecords } from "./usage-rig";

const chat = "ship";
const session = "thread";
const generation = "season";
const message = "12";
const paths = {
  reader: "/api/v1/live/board-reader", chat: "/api/v1/chats/:chat/board", jobs: "/api/v1/jobs/board", run: "/api/v1/runs/:run/board",
  whole: "/api/v1/runs/:run/whole", range: "/api/v1/runs/:run/range", stream: "/api/v1/runs/:run/stream",
};

const boardLimits = () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30, documentBytes: 262144,
  pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 });

async function fixture(enabled: boolean, existing?: Bed, epoch = generation, tiny = false, configure?: (input: AuthorityMount) => void) {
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
    limits: boardLimits,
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
        provenance: () => undefined,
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
        provenance: () => undefined,
        visible: (_, scope, reader, ref) => scope.user === OWNER && reader === admitted.recipient
          && same(scope, admitted.scope) && same(ref, admitted.scope.grant),
        external: (_, ref) => same(ref, admitted.scope.grant) ? "current" : "unknown", destination: () => undefined, attest: () => false, observed: () => false,
        intake() { throw Error("unexpected"); }, release() {},
      };
    },
  };
  configure?.(input);
  const areas = composition.areas.map(area => !enabled || area.name !== "turn" ? area : { ...area, async mount(at: App) {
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
      send: (seq: number, event: StockTraceRecord["event"], change?: Partial<StockTraceRecord>) => void) => Promise<void>, turn?: string) {
      const authority = turns.authority!;
      const signal = new AbortController().signal;
      const held = await authority.read(auth, turn
        ? { kind: "run", operation: "run-heads", chat, session, turn, run, id: run, generation: epoch, depth: "summary" }
        : job
        ? { kind: "talks", operation: "talk-heads", chat: null, id: OWNER, depth: "summary" }
        : { kind: "talk", operation: "talk-page", chat, session, id: session, depth: "summary" }, signal, async s => s);
      const root = job ? "solo" : session;
      const path = { ...held.path, attempt: "first" };
      const store = input.store({ user: OWNER, chat: held.chat, session: root })!;
      // The disposable issuer owns this producer grant separately from
      // the catalog used to locate its branch.
      const grant = { space: path.space, kind: "producer", id: root, rev: epoch, digest: digest([store, run, path, epoch]) };
      // A held turn uses the same owner grant on its independently admitted producer.
      const scope: TrustedRunScope = turn ? held : { ...held, path, session: root, grant };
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
        const at = job ? { user: OWNER, session: root } : { user: OWNER, chat, session: root, turn };
        await call(trusted, (seq, event, change) => turns.env.trace.record!({
          scope: at, generation: trusted.generation, path: trusted.path, run, agent, attempt: 1, at: seq, seq, event, ...change,
        }));
      });
    }
    async function post(parking = false) {
      const token = await app.auth.mintSession("web shell");
      const writer = app.auth.answer("page", token.token, "tcp")!;
      expect(writer.credential?.hash).not.toBe(auth.credential?.hash);
      const signal = new AbortController().signal;
      const posted = turns.authority!.post(writer, session, message, {
        progress() {}, content() {}, finish() {}, error(e) {
          if (!parking || e.code !== "closed") throw Error(JSON.stringify(e));
        },
      }, signal, () => placed.set(session, null));
      return { posted };
    }
    return { app, bed, turns, state, auth, token, placed, read, produce, model, hold, post, lookup, facts: () => currentFacts(), close: () => bed.remove() };
  } catch (error) {
    await bed.remove();
    throw error;
  }
}

type Mounted = Awaited<ReturnType<typeof fixture>>;

function firstPosition(m: Mounted) {
  const port = m.turns.env.trace;
  const stream = port.stream!;
  const opened = Promise.withResolvers<StreamPiece>();
  port.stream = piece => {
    port.stream = stream;
    stream(piece);
    opened.resolve(piece);
  };
  return opened.promise;
}

async function selectedTurn(m: Mounted) {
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
}

// In-process transport only. Use the page credential, declared query decoder,
// mounted handlers, live hub and client parser without opening a listener.
function pageClient(m: Pick<Mounted, "app" | "token">, credential = m.token.token) {
  const routes = m.app.routes.fix();
  const calls: URL[] = [];
  const following = new Map<string, () => void>();
  let deliver: ((update: LiveUpdate) => void) | undefined;
  let interrupted = false;
  let intercept: ((url: URL, result: unknown) => Promise<void>) | undefined;
  const road: Road = {
    kind: "direct",
    async request(method, path, raw, token) {
      const url = new URL(path, "https://fixture.invalid");
      calls.push(url);
      const account = m.app.auth.answer("page", token, "tcp");
      if (!account) return { status: 401, text: "" };
      const [, , , resource, id, field] = url.pathname.split("/");
      const receipt = resource === "live" && id === "receipts";
      const key = receipt ? "op" : resource === "talks" ? "talk" : resource === "jobs" ? "job" : resource === "chats" ? "chat" : "run";
      const direct = ["/api/v1/talks", "/api/v1/settings/values", "/api/v1/service", paths.reader, paths.jobs].includes(url.pathname);
      const pattern = direct ? url.pathname : receipt ? "/api/v1/live/receipts/:op"
        : "/api/v1/" + resource + "/:" + key + (field ? "/" + field : "");
      if (method !== "GET" && !(method === "POST" && (resource === "runs" && (field === "pause" || field === "resume" || field === "stop")
        || resource === "talks" && field === "messages")))
        throw Error("unexpected write");
      const route = routes.get(pattern)?.get(method)?.route;
      const param = receipt ? field : id;
      if (!param && !direct || !route || "raw" in route || route.access !== "page") throw Error("missing route");
      const body: unknown = raw === undefined ? undefined : JSON.parse(raw);
      if (route.body && bodyProblem(route.body, body)) throw Error("invalid body");
      // The server adds the page size to paged routes before decoding the first page.
      const fields = route.paged ? { ...route.query, limit: shape.optional(shape.whole({ least: 1 })) } : route.query;
      const parsed = readQuery(fields ?? {}, url.searchParams, pattern);
      if (!parsed.ok) throw Error(parsed.why);
      try {
        const result = await route.handle({ auth: account, user: account.user, params: !direct && param ? { [key]: decodeURIComponent(param) } : {},
          signal: new AbortController().signal, body, query: parsed.value });
        await intercept?.(url, result);
        return { status: 200, text: JSON.stringify(result) };
      } catch (error) {
        if (!(error instanceof RouteError)) throw error;
        if (method === "POST") await intercept?.(url, { status: error.status });
        return { status: error.status, text: JSON.stringify({ error: error.message, ...error.fields }) };
      }
    },
    onLive(next) { deliver = next; return () => { deliver = undefined; }; },
    async follow(chat) {
      const link = m.app.live.follow(chat, { take(_, message) {
        const batch = readBatch(JSON.parse(message));
        if (!batch) throw Error("invalid batch");
        if (!interrupted) deliver?.({ type: "events", ...batch });
        return true;
      } });
      following.set(chat, () => link.stop());
    },
    async unfollow(chat) { following.get(chat)?.(); following.delete(chat); },
    close() { for (const stop of following.values()) stop(); following.clear(); },
  };
  const { timers } = browserDeps();
  const client = createClient({
    timers, canSwitch: false, missing: createStore(null), settings: createUiSettings(null), close() {},
    async connect() {
      return { road, credential: { token: () => credential, async renew() { return false; } },
        state: { phase: "direct", address: "fixture" } };
    },
  });
  return { client, calls, timers, following, receive: (update: LiveUpdate) => deliver?.(update),
    interrupt(value: boolean) { interrupted = value; },
    hold(next?: (url: URL, result: unknown) => Promise<void>) { intercept = next; } };
}

const bounds = () => ({ renderMs: 1, keepRuns: 4, keepFailures: 3 });

test("admitted chat and job cuts recheck the mounted grant, writer, generation and page credential", async () => {
  const m = await fixture(true);
  try {
    const queries = spyOn(m.app.db, "query");
    expect(await m.read("chat")).toMatchObject({ activeComplete: false, scope: { branch: chat }, runs: [], gaps: [{ reason: "unknown" }] });
    expect(await m.read("jobs")).toMatchObject({ scope: { space: "bay" }, runs: [], gaps: [{ reason: "unknown" }] });
    await expect(m.read("reader", undefined, m.auth, "", { chat })).rejects.toMatchObject({ status: 403 });
    await expect(m.read("chat", undefined, { ...m.auth, credential: null })).rejects.toMatchObject({ status: 403 });
    await expect(m.read("run")).rejects.toMatchObject({ status: 503, message: "unavailable" });
    await selectedTurn(m);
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

test("the board reader pins the authenticated catalog without opening a second inventory", async () => {
  let activation = new AbortController();
  let lifetime = "one", cuts = 0;
  const m = await fixture(true, undefined, generation, false, input => {
    input.original = async () => undefined;
    input.live = {
      activation: () => ({ lifetime, signal: activation.signal }),
      board() {
        cuts++;
        return { rev: "one", current: () => true, read: async () => undefined };
      },
    };
  });
  const road = pageClient(m);
  const signal = new AbortController().signal;
  try {
    await selectedTurn(m);
    const read = (turn?: string) => readBoardReader(road.client, { chat, turn }, signal);
    const point = await read();
    expect(point).toEqual(await read(TURN));
    expect(point).toMatchObject({ user: OWNER, chat, scope: { turn: TURN, branch: chat }, expires: m.token.expires });
    expect(await readBoardReader(road.client, { chat: null }, signal)).toMatchObject({ user: OWNER, chat: null, scope: { space: "bay" } });
    expect(cuts).toBe(0);
    expect(road.following.size).toBe(0);
    expect(road.calls.every(url => url.pathname === paths.reader)).toBeTrue();
    const wire = await m.read("reader", signal, m.auth, "", { chat });
    expect(JSON.parse(JSON.stringify(wire))).toEqual(JSON.parse(JSON.stringify(point)));
    expect(JSON.stringify(wire)).not.toContain(m.auth.credential!.hash);
    expect(JSON.stringify(wire)).not.toContain(m.token.token);
    expect(JSON.stringify(wire)).not.toContain(digest("grant"));
    expect(await m.read("chat")).toMatchObject({ access: point.access, scope: point.scope });
    expect(cuts).toBe(1);
    const ask = (query: Record<string, string>) => m.read("reader", signal, m.auth, "", query);
    await expect(ask({ chat: "elsewhere" })).rejects.toMatchObject({ status: 503 });
    await expect(ask({ chat, turn: "missing" })).rejects.toMatchObject({ status: 403 });
    await expect(ask({ turn: TURN })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ chat, run: "alone" })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ chat, session })).rejects.toMatchObject({ status: 400 });
    await expect(m.read("reader", signal, { ...m.auth, listener: "command" })).rejects.toMatchObject({ status: 403 });
    const pending = ask({ chat });
    m.state.writer = "next";
    await expect(pending).rejects.toMatchObject({ status: 409 });
    const changed = await read();
    expect(changed.access).not.toBe(point.access);
    const lost = ask({ chat });
    activation.abort();
    await expect(lost).rejects.toMatchObject({ status: 409 });
    await expect(read()).rejects.toMatchObject({ status: 403 });
    activation = new AbortController();
    lifetime = "two";
    expect((await read()).access).not.toBe(changed.access);
    const abort = new AbortController();
    const cancelled = m.read("reader", abort.signal, m.auth, "", { chat });
    abort.abort(Error("cancelled"));
    await expect(cancelled).rejects.toThrow("cancelled");
    m.bed.clock.now = m.token.expires;
    await expect(ask({ chat })).rejects.toMatchObject({ status: 403 });
  } finally {
    road.client.close();
    await m.close();
  }
});

test("the reader lifetime expires without a follow event and navigation cancels an outstanding read", async () => {
  const lifetime = new AbortController();
  const m = await fixture(true, undefined, generation, false, input => {
    input.live = { activation: () => ({ lifetime: "one", signal: lifetime.signal }) };
  });
  const road = pageClient(m);
  const timers = handTimers();
  timers.advance(m.app.now());
  const app: UiApp = { client: road.client, timers, shell: "web", route: createStore({ page: "live" }),
    go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const dom = openPage();
  const root = document.createElement("div");
  const ready = Promise.withResolvers<AbortSignal>();
  const inFlight = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  function Live({ turn }: { turn?: string }) {
    const data = useReaderBoard({ chat, turn });
    const signal = data.steer.source.signal;
    if (signal) ready.resolve(signal);
    return null;
  }
  const draw = (turn?: string) => act(() => render(h(AppContext.Provider, { value: app }, h(Live, { turn })), root));
  try {
    await selectedTurn(m);
    await draw();
    const granted = await ready.promise;
    expect(granted.aborted).toBeFalse();
    await act(() => timers.advance(m.token.expires - timers.now() - 1));
    expect(granted.aborted).toBeFalse();
    await act(() => timers.advance(1));
    expect(granted.aborted).toBeTrue();
    expect(road.calls.filter(url => url.pathname === paths.reader)).toHaveLength(1);
    road.hold(async url => {
      if (url.pathname !== paths.reader) return;
      inFlight.resolve();
      await release.promise;
    });
    await draw(TURN);
    await inFlight.promise;
    await act(() => render(null, root));
    release.resolve();
    expect(road.following.size).toBe(0);
    expect(timers.waiting()).toBe(0);
  } finally {
    release.resolve();
    await act(() => render(null, root));
    road.client.close();
    dom.close();
    await m.close();
  }
});

for (const loss of ["point", "page", "turn"] as const) test("the board reader recovers after loss of the " + loss, async () => {
  const lifetime = new AbortController();
  const m = await fixture(true, undefined, generation, false, input => {
    input.live = { activation: () => ({ lifetime: "one", signal: lifetime.signal }) };
  });
  const road = pageClient(m);
  const app: UiApp = { client: road.client, timers: { ...road.timers, now: m.app.now }, shell: "web",
    route: createStore({ page: "live" }), go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const dom = openPage();
  const root = document.createElement("div");
  const release = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const points = () => road.calls.filter(u => u.pathname === paths.reader).length;
  road.hold(async url => {
    if (loss === "page" && url.pathname.endsWith("/board")) throw new RouteError(503, "unavailable");
    if (url.pathname !== paths.reader || points() !== 1) return;
    first.resolve();
    if (loss === "page") return;
    if (loss === "point") throw new RouteError(503, "unavailable");
    await release.promise;
  });
  let initial = true;
  const agreed = Promise.withResolvers<Steering>();
  let shown = Promise.withResolvers<ReturnType<typeof useReaderBoard>>();
  let latest!: ReturnType<typeof useReaderBoard>;
  function Live({ turn }: { turn?: string }) {
    latest = useReaderBoard({ chat, turn });
    if (initial && latest.problem) shown.resolve(latest);
    if (!latest.loading && !latest.stale && latest.steer.source.page) {
      shown.resolve(latest);
      if (points() >= 2 && latest.steer.source.signal) agreed.resolve(latest.steer);
    }
    return null;
  }
  const draw = (turn?: string) => act(() => render(h(AppContext.Provider, { value: app }, h(Live, { turn })), root));
  const flush = () => act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
  try {
    await draw();
    await first.promise;
    const original = await shown.promise;
    initial = false;
    await flush();
    expect(!!original.problem).toBe(loss === "page");
    expect(latest.steer.source.signal).toBeUndefined();
    expect(points()).toBe(1);
    shown = Promise.withResolvers();
    if (loss === "turn") {
      await selectedTurn(m);
      road.receive({ type: "reset", chat });
      const changed = await shown.promise;
      expect(changed.steer.source.page?.scope.turn).toBe(TURN);
      expect(changed.steer.source.signal).toBeUndefined();
      expect(points()).toBe(1);
      release.resolve();
    } else {
      road.hold();
      original.refresh();
      await shown.promise;
    }
    const recovered = await agreed.promise;
    expect(points()).toBe(2);
    expect(recovered.source.signal?.aborted).toBeFalse();
    await draw();
    expect(latest.steer).toBe(recovered);
    expect(points()).toBe(2);
    if (loss !== "turn") await selectedTurn(m);
    const waiting = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    road.hold(async url => {
      if (url.pathname === paths.reader && !url.searchParams.has("turn")) {
        waiting.resolve();
        await resume.promise;
      }
    });
    try {
      const oldRefresh = latest.refresh;
      oldRefresh();
      await waiting.promise;
      shown = Promise.withResolvers();
      await draw(TURN);
      await shown.promise;
      expect(recovered.source.signal?.aborted).toBeTrue();
      const selected = latest.steer;
      expect(selected.source.signal?.aborted).toBeFalse();
      resume.resolve();
      oldRefresh();
      await flush();
      expect(latest.steer).toBe(selected);
      expect(points()).toBe(4);
      expect(road.following.size).toBe(1);
      selected.save("line", { text: "2" });
      const retired = Promise.withResolvers<void>();
      selected.source.signal?.addEventListener("abort", () => retired.resolve(), { once: true });
      if (loss === "turn") {
        // A different writer supplies the new page. Replace that writer
        // again before the independent point can confirm its correlation.
        const correction = Promise.withResolvers<void>();
        m.state.writer = "second";
        road.hold(async url => {
          if (url.pathname.endsWith("/board")) m.state.writer = "third";
          if (url.pathname === paths.reader) correction.resolve();
        });
        road.receive({ type: "reset", chat });
        await correction.promise;
      } else if (loss === "page") {
        road.hold(async url => {
          if (url.pathname.endsWith("/board")) throw new RouteError(403, "forbidden");
        });
        road.receive({ type: "reset", chat });
      } else {
        road.hold();
        lifetime.abort();
        latest.refresh();
      }
      await retired.promise;
      await flush();
      expect(selected.drafts.size).toBe(0);
      expect(latest.steer.source.signal).toBeUndefined();
      if (loss === "page") latest.refresh();
      await draw(TURN);
      expect(points()).toBe(loss === "page" ? 4 : 5);
    } finally { resume.resolve(); }
  } finally {
    release.resolve();
    await act(() => render(null, root));
    expect(road.following.size).toBe(0);
    road.client.close();
    dom.close();
    await m.close();
  }
});

test("an ordinary mount serves the owner's board and denies a non-page reader", async () => {
  const m = await fixture(false);
  try {
    expect(await m.read("chat")).toMatchObject({ activeComplete: true, runs: [], gaps: [] });
    expect(await m.read("jobs")).toMatchObject({ runs: [], rows: [] });
    expect(await m.read("reader")).toMatchObject({ user: OWNER, chat: null });
    for (const key of ["jobs", "reader"] as const)
      await expect(m.read(key, undefined, { ...m.auth, listener: "command" })).rejects.toMatchObject({ status: 403 });
  }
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
      expect(cut.current()).toBeFalse();
      const paused = index.snapshot(scope);
      expect(paused.next()).toMatchObject({ view: { run, generation } });
      send(1, start);
      expect(paused.current()).toBeTrue();
      expect(accounted.mock.calls).toHaveLength(2);
      // No committed head on this fixture seat. Even an admitted hint has
      // no public labels before a scoped durable read succeeds.
      const missing = await m.read("chat");
      expect(missing).toMatchObject({ runs: [], rows: [] });
      expect(JSON.stringify(missing)).not.toContain(run);
      const pending = m.read("chat");
      send(3, ended);
      await expect(pending).rejects.toMatchObject({ status: 409 });
      expect(paused.current()).toBeFalse();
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
  expect(page).toMatchObject({ runs: [{ run, generation, source: "history", state: "ended", what: "talk" }], gaps: [], streamHeads: [] });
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
  const prefix = Promise.withResolvers<StreamPiece>();
  const observed: { facts?: Admission } = {};
  port.record = item => {
    observed.facts ??= m.facts();
    feed.push(structuredClone(item));
    record(item);
  };
  port.stream = piece => {
    feed.push(structuredClone(piece));
    stream(piece);
    prefix.resolve(piece);
  };
  try {
    const { posted } = await m.post();
    const signal = new AbortController().signal;
    const authority = m.turns.authority!;
    try {
      await Promise.race([m.model.received(1), posted.then(() => { throw Error("premature"); })]);
      const { agent, call, attempt, text, textAt } = await Promise.race([prefix.promise, posted.then(() => { throw Error("ended"); })]);
      expect({ text, textAt }).toEqual({ text: "A", textAt: 0 });
      const { run, scope } = m.state.enrolled!;
      const hint = m.turns.trace[boardLifecycle]!.snapshot(scope);
      expect(hint.get(scope, run)).toMatchObject({ run, generation, what: "talk" });
      expect(m.app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ?").get(OWNER, run)).toBeNull();
      const active = await m.read("chat");
      expect(active).toMatchObject({ runs: [{ generation, run, source: "live", state: "active", what: "talk" }] });
      if (!isRecord(active)) throw Error("missing");
      const positioned = { agent, call, attempt, run, generation, textAt: 1, thinkingAt: 0, scope: { user: OWNER, chat, session } };
      expect(active.streamHeads).toEqual([positioned]);
      expect(hint.details(scope, run, 1, 1)).toEqual({ omitted: "oversize" });
      expect(hint.details(scope, run, 0, 1024)).toEqual({ omitted: "oversize" });
      expect(await m.read("chat")).toMatchObject({ asOf: active.asOf, streamHeads: [positioned] });
      expect(await m.read("run", signal, m.auth, run, { chat, session, generation })).toMatchObject({ streamHeads: [positioned] });
      const slice = { chat, session, generation, agent, call, attempt, field: "text", from: 0, to: 1 };
      const recovered = await m.read("stream", signal, m.auth, run, slice);
      if (!isRecord(recovered)) throw Error("stream");
      expect(recovered).toMatchObject({ agent, call, attempt, run, generation, from: 0 });
      // The writer can still have an uncommitted prefix. A high is never material.
      if (recovered.unavailable === "unknown") {
        expect(recovered.to).toBe(0);
        expect(recovered.text).toBeUndefined();
      } else expect(recovered).toMatchObject({ scope: scope.path, to: 1, text: "A", missing: [] });
      expect(await m.read("stream", signal, m.auth, run, { ...slice, attempt: attempt + 1 }))
        .toMatchObject({ attempt: attempt + 1, to: 0, unavailable: "unknown" });
      const heads = await authority.read(m.auth, { kind: "run", operation: "run-heads", depth: "summary",
        session, chat, run, id: run, generation }, signal, page => {
        expect(page.path).toEqual(scope.path);
        expect(page.grant).toEqual(scope.grant);
        return m.turns.harness.watches.runHeads!(page, run, { limit: 1, signal });
      });
      const head = heads.items[0]!;
      expect(head).toMatchObject({ run, generation, state: "active" });
      expect(active.runs).toMatchObject([{ scope: { session, chat, user: OWNER }, path: scope.path,
        rev: head.rev, liveRev: undefined }]);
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
    expect(await m.read("chat")).toMatchObject({ runs: [], rows: [], streamHeads: [], gaps: [{ reason: "unknown" }] });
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

test("the mounted client follows one enrolled run through a live cut, continuation, end and revocation", async () => {
  const m = await fixture(true);
  const p = pageClient(m);
  const { client, timers } = p;
  const signal = new AbortController().signal;
  const stops: (() => void)[] = [];
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const opening = firstPosition(m);
  try {
    const { posted } = await m.post();
    const terminal = Promise.withResolvers<BoardWatch>();
    try {
      const prefix = await Promise.race([opening, posted.then(() => { throw Error("premature"); })]);
      const { run } = m.state.enrolled!;
      const key = { run, generation, scope: { user: OWNER, chat, session } };
      const active = Promise.withResolvers<BoardWatch>();
      const more = Promise.withResolvers<BoardWatch>();
      const pinned = Promise.withResolvers<BoardWatch>();
      stops.push(watchChat(client, chat, timers, watch => {
        if (watch.loading) return;
        if (watch.problem) { active.reject(Error(watch.problem)); more.reject(Error(watch.problem)); }
        else if (watch.model.board?.more) active.resolve(watch);
        else if (watch.model.board) more.resolve(watch);
      }, bounds));
      const first = await active.promise;
      expect(first.model.board?.runs).toMatchObject([{ ...key, source: "live", state: "active" }]);
      first.next();
      const second = await more.promise;
      expect(second.model.board?.gaps).toEqual([{ reason: "unknown" }]);
      expect(second.model.board?.runs).toHaveLength(1);
      const start = p.calls.length;
      p.hold(async url => {
        if (url.pathname.endsWith("/stream")) {
          arrived.resolve();
          await release.promise;
        }
      });
      stops.push(watchRun(client, key, timers, watch => {
        if (watch.loading) return;
        if (watch.problem) { pinned.reject(Error(watch.problem)); terminal.reject(Error(watch.problem)); }
        else if (watch.model.board?.runs[0]?.state === "ended") terminal.resolve(watch);
        else if (watch.model.board) pinned.resolve(watch);
      }, bounds));
      const live = await pinned.promise;
      stops[0]!();
      expect(p.following.size).toBe(1);
      expect(live.model.board?.runs).toMatchObject([{ ...key, state: "active" }]);
      const head = boardOf(live.model).rows.find(r => r.kind === "call_started")?.stream;
      if (!head) throw Error("missing stream");
      expect(head).toMatchObject({ ...key, call: 1, attempt: prefix.attempt, textAt: 1, thinkingAt: 0 });
      await arrived.promise;
      expect(live.streams?.get(head)).toMatchObject({ text: "", missing: true });
      const path = live.model.board!.runs[0]!.path;
      const deliver = (attempt: number) => p.receive({ type: "events", chat, events: [{
        chat, at: 1, seq: 4, kind: "delta", data: { ...head, path, attempt, at: 1, fromSeq: 1, toSeq: 1, textAt: 1, text: "1" },
      }] });
      deliver(head.attempt + 1);
      deliver(head.attempt);
      expect(live.streams?.get(head)?.missing).toBeTrue();
      const seek = p.calls.slice(start).filter(url => url.pathname.endsWith("/stream"));
      expect(seek).toHaveLength(1);
      expect(Object.fromEntries(seek[0]!.searchParams)).toMatchObject({
        chat, session, generation, agent: head.agent, call: String(head.call), attempt: String(head.attempt), from: "0", to: "1",
      });
    } finally {
      m.hold.open();
      await posted;
    }
    const end = await terminal.promise;
    release.resolve();
    expect(end.model.board?.streamHeads).toEqual([]);
    const board = boardOf(end.model, end.stale);
    expect(board.commands).toEqual([]);
    const item = board.rows.find(r => r.kind === "call_ended")!;
    expect(item).toBeDefined();
    expect(await end.whole!.read(item, "text", signal)).toEqual({ text: "A1" });
    expect(p.calls.some(url => url.pathname.endsWith("/whole"))).toBeTrue();
    expect(p.calls.some(url => url.pathname.endsWith("/range"))).toBeTrue();
    for (const stop of stops) stop();
    expect(p.following.size).toBe(0);
    const history = Promise.withResolvers<BoardWatch>();
    const denied = Promise.withResolvers<BoardWatch>();
    stops.push(watchRun(client, item, timers, watch => {
      if (watch.problem) denied.resolve(watch);
      else if (!watch.loading && watch.model.board) history.resolve(watch);
    }, bounds));
    const saved = await history.promise;
    expect(saved.model.board?.runs).toMatchObject([{ source: "history", state: "ended" }]);
    const row = boardOf(saved.model).rows.find(r => r.kind === "call_ended")!;
    expect(await saved.whole!.read(row, "text", signal)).toEqual({ text: "A1" });
    const expanded = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    p.hold(async url => {
      if (url.pathname.endsWith("/range")) {
        expanded.resolve();
        await late.promise;
      }
    });
    const response = saved.whole!.read(row, "event", signal);
    await expanded.promise;
    m.state.barred = true;
    p.receive({ type: "reset", chat });
    try {
      await expect(response).rejects.toThrow();
      expect((await denied.promise).model.board).toBeUndefined();
    } finally {
      late.resolve();
    }
    await expect(saved.whole!.read(row, "text", signal)).rejects.toThrow();
  } finally {
    release.resolve();
    for (const stop of stops) stop();
    client.close();
    await m.close();
  }
});

test("an enrolled page binds commands and waiting items to the reader, writer and current cut", async () => {
  const signal = new AbortController().signal;
  const issued = new Map<string, Original>();
  let issue: ((op: string) => void) | undefined;
  let member!: LiveSelection;
  let observe: (() => Promise<string | undefined>) | undefined;
  let facts: RunObservation | undefined;
  let serial = 1;
  let blocked = false;
  let interrupt: (() => void) | undefined;
  let task: string | null | undefined;
  let address = new AbortController();
  const open = (bed?: Bed) => fixture(true, bed, generation, false, input => {
    const lifetime = new AbortController();
    const seat = input.seat;
    input.seat = owner => {
      const held = seat(owner);
      if (!held || !task || owner.session !== session) return held;
      return { ...held, check: key => digest(key) === task ? "owned" : "unknown", interrupted: run => run === member.run };
    };
    input.live = {
      activation: (_, key) => ({ lifetime: "wave", signal: key?.kind === "run" ? address.signal : lifetime.signal }),
      board(catalog, budget) {
        if (blocked || catalog.chat !== chat) return;
        expect(budget).toMatchObject({ rows: 50, bytes: 65536 });
        const rev = String(serial);
        return {
          rev, waitingRev: "questions", idle: [{ key: "inbox", rev: "empty", incarnation: "new", held: false }],
          current: () => !blocked && rev === String(serial),
          async read(scope, run) {
            if (run !== facts?.run || scope.chat !== chat || scope.session !== session) return;
            interrupt?.();
            return facts;
          },
        };
      },
    };
    input.original = async (call, op) => {
      if (call.selection?.press?.op === op && !issued.has(op)) issue?.(op);
      const intent = issued.get(op);
      if (intent) return { current: () => blocked ? undefined : intent, head: () => intent.live?.head, release() {} };
    };
    const enroll = input.enroll!;
    input.enroll = async (request, signal) => {
      const runner = await enroll(request, signal);
      if (!runner) return;
      const { run, agent, scope: { user, chat, session, generation } } = request;
      member = { id: "seat", run, agent, scope: { user, chat, session }, generation, kind: "talk" };
      return { ...runner, liveActor: {
        member: () => member,
        observe(read) { observe = read; return () => { observe = undefined; }; },
        retained(op) {
          const original = issued.get(op);
          if (!blocked && original) return { original };
        },
      } };
    };
  });
  const first = await open();
  const head = (m: typeof first) => m.turns.authority!.read(m.auth, {
    kind: "talk", chat, session, id: session, operation: "talk-head", depth: "summary",
  }, signal, async scope => {
    const result = await m.turns.harness.talks!.head!(scope);
    if ("unavailable" in result) throw Error(result.unavailable);
    return { scope, rev: result.rev, stoppable: result.stoppable };
  });
  try {
    await selectedTurn(first);
    const opening = firstPosition(first);
    const { posted } = await first.post(true);
    try {
      await Promise.race([opening, posted.then(() => { throw Error("ended"); })]);
      const { run, agent } = member;
      const { scope, rev, stoppable } = await head(first);
      expect(stoppable).toEqual({ run, generation });
      const { attempt, epoch } = scope.path;
      const actual = await observe!();
      if (!actual) throw Error("attempt");
      expect(actual).toMatch(/^[0-9a-f]{64}$/);
      expect(actual).not.toBe(attempt);
      const args = { secret: "837429" };
      const approval = { id: "check", run, generation, agent: agent.id, callId: "call", tool: "tool", lane: "lane",
        argsDigest: digest(args), rev: "ask" };
      await first.app.writes.run(db => db.run(`INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
        VALUES(?,?,?,NULL,NULL,?,?,?,?,?,?,'waiting')`,
      [OWNER, approval.id, chat, JSON.stringify(agent), approval.callId, approval.tool, approval.lane, JSON.stringify(args), 10]));
      const text = "2".repeat(80);
      facts = {
        scope, store: "dock", writer: "first", state: "active", run, members: [member], complete: true,
        runHold: { rev: "free", holds: [] }, talk: { rev },
        agents: [{ agent: agent.id, rev: "seat", attempt: actual, change: true, retry: "now",
          current: { model: "1" }, pending: { connection: "2" }, applied: { effort: "off" } }],
        windows: [{ name: "glass", rev: "pane" }, { name: "old", rev: "past", expires: 1 }],
        waiting: { rev: "questions", records: [
          { run, scope: member.scope, what: "talk", id: "wait", rev: "asked", agent, since: 10,
            reason: { on: "approval", call: approval.callId, id: approval.id } },
          { run, scope: member.scope, what: "talk", id: "player", rev: "asking", agent, since: 11,
            reason: { on: "player", call: "ask", question: "q" } },
        ], player: [
          { run, agent, call: "ask", state: "open", id: "q", rev: "p", at: 11, text, attach: ["file"] },
          { run, agent, call: "other", state: "open", id: "expired", rev: "x", at: 2, text: "9", expires: 1 },
        ], approvals: [{ target: approval, text: "0", summary: "3", at: 10 }] },
      };
      const page = await first.read("chat");
      if (!isRecord(page) || !isRecord(page.waiting) || !Array.isArray(page.choices)) throw Error("choices");
      const { access, waitingRev } = page;
      expect(access).toBeString();
      expect(waitingRev).toBeString();
      const pin = { chat, epoch, run, attempt, generation };
      expect(page).toMatchObject({ runs: [{ run, state: "active", liveRev: "free", held: false, holds: [],
        asking: [{ id: "q", preview: text.slice(0, 64), size: 80, attach: ["file"] }] }] });
      expect(page).toMatchObject({ runs: [{ waits: [{ id: "wait", since: 10 }, { id: "player", since: 11 }],
        activity: { waiting: { count: 2, oldest: { kind: "approval", id: "check", at: 10, agent: agent.id } } } }] });
      expect(page.waiting).toMatchObject({ rev: waitingRev, items: [
        { kind: "player", id: "q", press: { ...pin, rev: "p" }, text, attach: ["file"] },
        { kind: "approval", id: "check", args: "3", press: { ...pin, rev: "ask" } },
      ] });
      for (const hidden of [args.secret, approval.argsDigest, first.auth.credential!.hash, "expired"]) {
        expect(JSON.stringify(page)).not.toContain(hidden);
      }
      expect(page.choices).toMatchObject([
        { kind: "session", idle: true, held: false, key: "inbox", press: { epoch, chat, generation, sessionIncarnation: "new", rev: "empty" } },
        { kind: "talk", press: { ...pin, rev }, stop: { affected: [session], survivors: [], lead: null } },
        { kind: "window", name: "glass", press: { ...pin, rev: "pane" } },
        { kind: "agent", press: { ...pin, attempt: actual, rev: "seat" }, change: true, retry: "now",
          current: { model: "1" }, pending: { connection: "2" }, applied: { effort: "off" } },
      ]);
      expect(await first.read("chat")).toMatchObject({ access, waitingRev, choices: page.choices });
      const pageToken = await first.app.auth.mintSession("web shell");
      const p = pageClient(first, pageToken.token);
      const watches: BoardWatch[] = [];
      let ready = Promise.withResolvers<BoardWatch>();
      const show = (w: BoardWatch) => {
        watches.push(w);
        if (!w.loading && (w.problem || w.model.board)) ready.resolve(w);
      };
      const stop = watchChat(p.client, chat, p.timers, show, bounds);
      try {
        const live = await ready.promise;
        const grant = { ...await readBoardReader(p.client, { chat }, signal), signal };
        expect(grant).toMatchObject({ user: OWNER, chat, access: live.access, scope: { turn: TURN }, expires: pageToken.expires });
        expect(JSON.stringify(grant)).not.toContain(first.auth.credential!.hash);
        expect(JSON.stringify(grant)).not.toContain(scope.grant.digest);
        const target = { run, generation, scope: member.scope };
        const exact = await readBoardReader(p.client, { chat, target }, signal);
        expect(exact.access).toBe(grant.access);
        expect(exact.scope.turn).toBeUndefined();
        await expect(readBoardReader(p.client, { chat, target: { ...target, scope: { ...member.scope, session: "crew" } } },
          signal)).rejects.toMatchObject({ status: 403 });
        const sourceFor = (watch: BoardWatch, turn?: string) =>
          commandSource({ watch, selection: { chat, turn }, grant }, first.app.now());
        const data = sourceFor(live);
        expect(data.current(first.app.now())).toBeTrue();
        expect(data.page?.access).toBeTruthy();
        expect(data.page?.access).not.toBe(access);
        expect(data.waitingRev).toBeTruthy();
        expect(data.waitingRev).not.toBe(waitingRev);
        const menu = menuOf(data, first.app.now());
        expect(menu.choices).toMatchObject([{ kind: "session", key: "inbox", idle: true }, { kind: "talk", session },
          { kind: "window" }, { kind: "agent", press: { attempt: actual } }]);
        expect(menu.decisions.map(d => d.id)).toEqual(["check", "q"]);
        expect(menu.choices).toHaveLength(4);
        const pause = menu.run(null);
        if (!pause) throw Error("hold");
        for (const failed of [{ ...live, problem: "" }, { ...live, stale: true }]) {
          let sent = 0;
          const invalid = new Steering(sourceFor(failed), async () => { sent++; throw Error("unexpected"); },
            { ...p.timers, now: first.app.now }, 1, 1000);
          try {
            expect(failed.current({ chat })).toBeTrue();
            expect(invalid.stale).toBeTrue();
            invalid.send({ kind: "pause", target: pause });
            expect(invalid.entries.size).toBe(0);
            expect(sent).toBe(0);
          } finally { invalid.close(); }
        }
        expect(data.page?.more).toBeTrue();
        ready = Promise.withResolvers<BoardWatch>();
        live.next();
        expect(data.current(first.app.now())).toBeFalse();
        const second = await ready.promise;
        expect(p.calls.some(url => url.searchParams.has("cursor"))).toBeTrue();
        expect(second.model.board?.choices).toEqual(live.model.board?.choices);
        expect(second.model.board?.waiting).toEqual(live.model.board?.waiting);
        // An incomplete inventory cannot certify the line's default target.
        expect(second.model.board?.gaps).toContainEqual({ reason: "unknown" });
        expect(menuOf(sourceFor(second), first.app.now()).choices).toEqual([]);
        const prior = facts;
        facts = { ...prior, windows: [], waiting: { rev: "questions", records: [], player: [], approvals: [] } };
        serial++;
        ready = Promise.withResolvers<BoardWatch>();
        const lost = { from: 1, to: 3, run, generation };
        const begin = watches.length;
        p.receive({ type: "events", chat, events: [], missed: lost });
        const current = await ready.promise;
        expect(current.behind).toBe(3);
        expect(p.calls.some(url => url.pathname.endsWith("/board") && url.searchParams.has("from")
          && url.searchParams.get("generation") === generation)).toBeTrue();
        expect(current.model.board?.waitingRev).not.toBe(data.waitingRev);
        expect(current.model.board?.waiting?.items).toEqual([]);
        expect(current.model.board?.choices?.map(c => c.kind)).toEqual(["session", "talk", "agent"]);
        for (const w of watches.slice(begin)) {
          const offered = menuOf(sourceFor(w), first.app.now());
          expect(offered.decisions).toEqual([]);
          expect(offered.choices.some(c => c.kind === "window")).toBeFalse();
        }
        facts = prior;
        serial++;
        ready = Promise.withResolvers<BoardWatch>();
        const endTurn = watchTurn(p.client, chat, TURN, p.timers, show, bounds);
        try {
          const chosen = await ready.promise;
          expect(chosen.model.board?.scope.turn).toBe(TURN);
          expect(chosen.model.board?.runs).toEqual([]);
          expect(chosen.model.board?.choices ?? []).toEqual([]);
          expect(chosen.model.board?.waiting?.items).toEqual([]);
          expect(menuOf(sourceFor(chosen, TURN), first.app.now()).choices).toEqual([]);
          expect(p.following.size).toBe(1);
        } finally { endTurn(); }
        ready = Promise.withResolvers<BoardWatch>();
        const account = first.app.auth.answer("page", pageToken.token, "tcp");
        if (!account?.credential) throw Error("reader");
        await first.app.auth.endSession(account.credential.hash);
        p.receive({ type: "reset", chat });
        const denied = await ready.promise;
        expect(denied.problem).toBeTruthy();
        expect(denied.model.board).toBeUndefined();
        expect(denied.access).toBeUndefined();
        expect(sourceFor(denied).current(first.app.now())).toBeFalse();
        expect(menuOf(sourceFor(denied), first.app.now()).choices).toEqual([]);
      } finally {
        stop();
        p.client.close();
        expect(p.following.size).toBe(0);
      }
      const token = await first.app.auth.mintSession("web shell");
      const reader = first.app.auth.answer("page", token.token, "tcp")!;
      const another = await first.read("chat", signal, reader);
      if (!isRecord(another)) throw Error("reader");
      expect(another.access).not.toBe(access);
      expect(another.waitingRev).not.toBe(waitingRev);
      await first.app.auth.endSession(reader.credential!.hash);
      await expect(first.read("chat", signal, reader)).rejects.toMatchObject({ status: 403 });
      expect(await first.read("jobs")).toMatchObject({ waitingRev: null });
      const current = facts;
      const originalAddress = address;
      interrupt = () => { address = new AbortController(); };
      await expect(first.read("chat")).rejects.toMatchObject({ status: 409 });
      address = originalAddress;
      const stopped = new AbortController();
      interrupt = () => stopped.abort(Error("cancelled"));
      await expect(first.read("chat", stopped.signal)).rejects.toThrow("cancelled");
      interrupt = () => { blocked = true; };
      await expect(first.read("chat")).rejects.toMatchObject({ status: 409 });
      blocked = false;
      interrupt = () => { serial++; };
      await expect(first.read("chat")).rejects.toMatchObject({ status: 409 });
      interrupt = undefined;
      if (typeof page.next !== "string") throw Error("cursor");
      await expect(first.read("chat", signal, first.auth, run, { cursor: page.next })).rejects.toMatchObject({ status: 409 });
      facts = { ...current, scope: { ...scope, session: "other" } };
      await expect(first.read("chat")).rejects.toMatchObject({ status: 409 });
      facts = { ...current, waiting: { rev: "questions", records: [], player: [], approvals: [] } };
      expect(await first.read("chat")).toMatchObject({ runs: [{ waits: [], asking: [], activity: { waiting: { count: 0 } } }] });
      facts = { ...current, waiting: { rev: "questions", records: [{ run: "other", scope: member.scope,
        what: "talk", rev: "w", id: "outside", since: 1, reason: { on: "held" } }], player: [], approvals: [] } };
      expect(JSON.stringify(await first.read("chat"))).not.toContain("outside");
      facts = { ...current, complete: false, waiting: { ...current.waiting, rev: "old" } };
      expect(await first.read("chat")).toMatchObject({ runs: [{ liveRev: undefined, asking: undefined }],
        choices: [{ kind: "session" }, { kind: "window" }], waiting: { items: [] } });
      facts = { ...current, windows: Array.from({ length: 51 }, () => ({ name: "x", rev: "1" })) };
      expect(await first.read("chat")).toMatchObject({ runs: [{ liveRev: undefined }], gaps: [{ reason: "oversize" }],
        choices: [{ kind: "session" }], waiting: { items: [] } });
      facts = current;
      blocked = true;
      expect(await first.read("chat")).toMatchObject({ waitingRev: null, runs: [{ liveRev: undefined }] });
      blocked = false;
      await first.app.writes.run(db => db.run("UPDATE approval SET args='{}' WHERE user=? AND id=?", [OWNER, approval.id]));
      expect(await first.read("chat")).toMatchObject({ runs: [{ waits: undefined }], waiting: { items: [{ kind: "player" }] } });
      const client = pageClient(first);
      const point = Promise.withResolvers<void>();
      const waiting = Promise.withResolvers<void>();
      client.hold(async url => {
        if (url.pathname !== paths.reader) return;
        waiting.resolve();
        await point.promise;
      });
      const dom = openPage();
      const root = document.createElement("div");
      const timers = { ...client.timers, now: first.app.now };
      const app: UiApp = { client: client.client, timers, shell: "web", route: createStore({ page: "live" }),
        go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
      let displayed = Promise.withResolvers<Steering>();
      const opened: string[] = [];
      const failed = Promise.withResolvers<ReturnType<typeof useReaderBoard>>();
      let latest!: ReturnType<typeof useReaderBoard>;
      let reading = true;
      function Live() {
        const data = useReaderBoard({ chat }, (_, ref) => opened.push(ref));
        latest = data;
        if (data.problem) failed.resolve(data);
        if (!data.loading && !data.stale && data.board.heads.length && (reading || !data.steer.stale)) {
          expect(data.steer.board).toBe(data.board);
          displayed.resolve(data.steer);
        }
        return null;
      }
      const draw = () => act(() => {
        render(h(AppContext.Provider, { value: app }, h(Live, {})), root);
      });
      const release = Promise.withResolvers<void>();
      try {
        await draw();
        await waiting.promise;
        const readOnly = await displayed.promise;
        expect(readOnly.board.heads[0]?.active).toBeTrue();
        expect(readOnly.board.commands).toEqual([]);
        expect(readOnly.menu.choices).toEqual([]);
        const before = client.calls.length;
        displayed = Promise.withResolvers<Steering>();
        reading = false;
        point.resolve();
        const steer = await displayed.promise;
        expect(client.calls).toHaveLength(before);
        expect(client.calls.filter(u => u.pathname === paths.reader)).toHaveLength(1);
        expect(access).toBe(steer.source.page?.access);
        expect(steer.source.page?.scope.turn).toBe(TURN);
        expect(client.following.size).toBe(1);
        const lifetime = steer.source.signal;
        expect(lifetime?.aborted).toBeFalse();
        expect(steer.menu.stop(null)).toMatchObject({ kind: "talk", session });
        const item = steer.menu.decisions.find(d => d.kind === "player");
        if (!item || item.kind !== "player" || !item.attach?.[0]) throw Error("attachment");
        steer.source.attachment?.(item, item.attach[0]);
        expect(opened).toEqual(["file"]);
        for (const kind of ["pause", "letGo"] as const) {
          const request = kind === "pause" ? "pause" : "resume";
          const target = steer.menu.run(null);
          if (!target || !facts.runHold) throw Error("missing hold");
          const observed = { ...pin, rev: facts.runHold.rev };
          expect(target.press).toMatchObject(observed);
          const action = { kind, run };
          const view = { scope: member.scope, run, generation, rev: observed.rev, what: "talk" as const,
            agents: [agent], started: 1, held: kind === "letGo", sessions: [] };
          issue = op => {
            const plan = steerPlan(action, { user: OWNER, session, live: view, observed }, { ...observed, op });
            issued.set(op, { ...plan, live: { scope, writer: "first", store: "dock", action, view,
              head: { generation, rev: observed.rev, target: run, run, epoch, attempt, members: [member] } } });
          };
          const response = Promise.withResolvers<unknown>();
          const runHold: RunObservation["runHold"] = { rev: kind, holds: kind === "pause" ? ["run"] : [] };
          client.hold(async (url, result) => {
            if (!url.pathname.endsWith("/" + request)) return;
            facts = { ...current, runHold };
            serial++;
            response.resolve(result);
            if (kind === "pause") await release.promise;
          });
          const effective = Promise.withResolvers<void>();
          const off = steer.updates.subscribe(() => {
            if (steer.lastResult?.result.receipt.requested === kind) effective.resolve();
            else if (steer.problem || [...steer.entries.values()].some(e => e.problem)) effective.reject(Error("unresolved"));
          });
          try {
            steer.send({ kind: request, target });
            const entry = [...steer.entries.values()][0];
            if (!entry) throw Error("press");
            const op = entry.pin.op;
            expect(await Promise.race([response.promise, effective.promise])).toMatchObject({ done: true,
              receipt: { op, requested: kind, state: "effective", generation, target: run } });
            if (kind === "pause") {
              expect(steer.entries.size).toBe(1);
              expect(steer.lastResult).toBeUndefined();
              client.receive({ type: "reset", chat: "elsewhere" });
              expect(steer.stale).toBeFalse();
              client.hold(async url => {
                if (url.pathname.endsWith("/board")) throw new RouteError(503, "unavailable");
              });
              client.client.reconnect();
              expect(steer.stale).toBeTrue();
              expect(steer.entries.size).toBe(1);
              release.resolve();
              const lost = await failed.promise;
              expect(lost.steer.stale).toBeTrue();
              expect(lifetime?.aborted).toBeFalse();
              expect(steer.entries.size).toBe(1);
              const receipts = () => client.calls.filter(u => u.pathname.endsWith("/receipts/" + op));
              reading = true;
              client.hold(async url => {
                if (url.pathname === paths.reader) throw new RouteError(503, "unavailable");
              });
              displayed = Promise.withResolvers<Steering>();
              lost.refresh();
              expect(await displayed.promise).toBe(steer);
              expect(steer.stale).toBeTrue();
              expect(steer.entries.get(entry.pin.key)).toBe(entry);
              expect(steer.menu.choices).toEqual([]);
              expect(receipts()).toHaveLength(0);
              const confirm = Promise.withResolvers<void>();
              client.hold(async url => {
                if (url.pathname === paths.reader) await confirm.promise;
              });
              try {
                displayed = Promise.withResolvers<Steering>();
                latest.refresh();
                expect(await displayed.promise).toBe(steer);
                expect(steer.stale).toBeTrue();
                steer.check(entry);
                expect(receipts()).toHaveLength(0);
                expect(steer.shortcut("p", null)).toBeFalse();
                reading = false;
              } finally { confirm.resolve(); }
            }
            await effective.promise;
            expect(steer.lastResult?.result.receipt).toMatchObject({ op, requested: kind, state: "effective" });
            expect(steer.entries.size).toBe(0);
            expect(client.calls.filter(u => u.pathname.endsWith("/" + request))).toHaveLength(1);
            if (kind === "pause") expect(client.calls.filter(u => u.pathname.endsWith("/receipts/" + op))).toHaveLength(1);
          } finally { off(); }
          displayed = Promise.withResolvers<Steering>();
          expect(await displayed.promise).toBe(steer);
          expect(steer.source.signal).toBe(lifetime);
          expect(client.calls.filter(u => u.pathname === paths.reader)).toHaveLength(4);
          expect(client.following.size).toBe(1);
          const updated = await first.read("chat");
          if (kind === "pause") expect(JSON.stringify(updated)).not.toContain('"retry":"now"');
          expect(updated).toMatchObject({ access, runs: [{ run, liveRev: kind,
            holds: runHold.holds, held: kind === "pause" }] });
        }
        steer.save("line", { text: "1" });
        const signedOut = Promise.withResolvers<void>();
        const off = client.client.state.subscribe(s => { if (s.phase === "signed-out") signedOut.resolve(); });
        await first.app.auth.endSession(first.auth.credential!.hash);
        client.receive({ type: "reset", chat });
        await signedOut.promise;
        off();
        expect(lifetime?.aborted).toBeTrue();
        expect(steer.drafts.size).toBe(0);
        expect(steer.lastResult).toBeUndefined();
      } finally {
        issue = undefined;
        point.resolve();
        release.resolve();
        await act(() => render(null, root));
        expect(client.following.size).toBe(0);
        client.client.close();
        dom.close();
      }
      task = first.placed.get(session);
      expect(task).toBeString();
      await first.turns.harness.close();
      await first.app.close();
      await posted;
      const next = await open(first.bed);
      const parked = await head(next);
      expect(parked.stoppable).toEqual({ run, generation });
      facts = { ...current, scope: parked.scope, state: "parked", members: [], talk: { rev: parked.rev } };
      const exact = () => next.read("run", signal, next.auth, run, { chat, session, generation });
      expect(await exact()).toMatchObject({ streamHeads: [], runs: [{ source: "live", state: "parked", agents: undefined, liveRev: undefined }],
        choices: [{ kind: "talk", press: { rev: parked.rev }, stop: { lead: null } }], waiting: { items: [] } });
      const road = pageClient(next);
      const target = { run, generation, scope: member.scope };
      let loaded = Promise.withResolvers<BoardWatch>();
      const unwatch = watchRun(road.client, target, road.timers, w => {
        if (w.problem) loaded.reject(Error(w.problem));
        else if (!w.loading && w.model.board) loaded.resolve(w);
      }, bounds);
      try {
        const original = await loaded.promise;
        const selection = { chat, target };
        const grant = { ...await readBoardReader(road.client, selection, signal), signal };
        expect(original.access).toBe(grant.access);
        expect(grant.scope.turn).toBeUndefined();
        const wrong = { ...target, scope: { ...target.scope, user: "unrelated" } };
        await expect(readBoardReader(road.client, { chat, target: wrong }, signal)).rejects.toMatchObject({ status: 409 });
        await expect(readBoardReader(road.client, { chat, target: { ...target, generation: "previous" } }, signal))
          .rejects.toMatchObject({ status: 403 });
        await expect(readBoardReader(road.client, { chat, target: { ...target, run: "unrelated" } }, signal))
          .rejects.toMatchObject({ status: 503 });
        const check = (watch: BoardWatch) => {
          const data = commandSource({ watch, selection, grant }, next.app.now());
          const menu = menuOf(data, next.app.now());
          expect(data.board.heads[0]).toMatchObject({ state: "parked", active: false, commands: [] });
          expect(menu.stop(null)).toMatchObject({ kind: "talk", session, press: { ...pin, rev: parked.rev } });
          expect(menu.choices).toHaveLength(1);
          expect(menu.decisions).toEqual([]);
          expect(menu.run(null)).toBeUndefined();
        };
        check(original);
        loaded = Promise.withResolvers<BoardWatch>();
        road.receive({ type: "events", chat, events: [], missed: { from: 1, to: 2, run, generation } });
        const repaired = await loaded.promise;
        expect(repaired.behind).toBe(2);
        check(repaired);
        const page = repaired.model.board;
        if (!page) throw Error("missing page");
        const seq = (page.watermarks[0]?.through ?? 0) + 1;
        loaded = Promise.withResolvers<BoardWatch>();
        road.receive({ type: "events", chat, events: [{ kind: "trace", chat, at: 1, seq, data: {
          ...target, path: page.runs[0].path, at: 1, seq, event: { kind: "run_started", run: "talk", lead: "voice" },
        } }] });
        expect(repaired.current(selection)).toBeFalse();
        const unsure = await loaded.promise;
        expect(unsure.model.board?.runs[0]?.state).toBe("parked");
        expect(unsure.model.board?.gaps).toContainEqual(expect.objectContaining({ reason: "unknown", from: seq }));
        const stale = commandSource({ watch: unsure, selection, grant }, next.app.now());
        expect(menuOf(stale, next.app.now()).stop(null)).toBeUndefined();
      } finally { unwatch(); road.client.close(); }
      facts = { ...facts, talk: { rev: "old" } };
      expect(await exact()).toMatchObject({ runs: [{ source: "history", state: "parked" }] });
    } finally {
      first.hold.open();
      await posted;
    }
  } finally { await first.close(); }
});

test("the writer's complete membership proves the lead, descendants, survivors and current job threshold", async () => {
  const m = await fixture(true);
  const limits = { boardReadRows: 20, boardReadBytes: 8192, traceShownChars: 64 };
  const run = "ship-run", turn = TURN;
  try {
    await m.produce(run, false, async trusted => {
      const scope = { ...trusted, chat, turn, path: { ...trusted.path, turn } };
      const root = { user: OWNER, chat, session, turn };
      const lead: LiveSelection = { id: "lead", run, scope: root, generation, tag: turn, kind: "lead", incarnation: "one",
        agent: { id: "a", key: "chief", definition: "chief", agentLane: "red" } };
      const wing: LiveSelection = { ...lead, id: "wing", kind: "stretch", incarnation: "two",
        agent: { id: "b", key: "wing", definition: "wing", agentLane: "blue" } };
      const child: LiveSelection = { id: "child", kind: "helper", run, scope: root, generation,
        agent: { id: "c", definition: "child" }, ownedBy: wing.id };
      const survivor: LiveSelection = { id: "other", kind: "job", job: "other", run: "other", scope: root, generation,
        agent: { id: "d", definition: "other", job: "other" } };
      const facts: RunObservation = {
        run, scope, store: "dock", writer: "first", state: "active", complete: true, members: [lead, wing, child, survivor],
        turn: { rev: "work", adapterGeneration: "adapter", lead: { key: "chief", standing: true } },
        sessions: [{ key: "chief", incarnation: "one", rev: "work", held: true, stop: true,
          work: { key: "chief", agent: "a", agentLane: "red", stretch: "one", state: "paused", since: 10 } }],
        lanes: [{ lane: "red", rev: "r", held: false, stop: true }, { lane: "blue", rev: "b", held: true, stop: true }],
      };
      const project = (input: RunObservation, adapter: boolean, what: "turn" | "stretch" = "turn") => controls(m.app, limits, input, {
        what, live: { scope: root, run, generation, what },
      }, undefined, () => true, () => {}, () => true, adapter).choices;
      const choices = project(facts, true);
      const stop = { affected: ["lead", "wing", "child"], survivors: ["other"], lead: { run, turn } };
      expect(choices).toMatchObject([
        { kind: "turn", stop },
        { kind: "session", lead: true, held: true, idle: false, press: { sessionIncarnation: "one" }, stop },
        { kind: "lane", lane: "red", held: false, stop: { affected: ["lead"], survivors: ["wing", "child", "other"], lead: stop.lead } },
        { kind: "lane", lane: "blue", held: true, stop: { affected: ["wing", "child"], survivors: ["lead", "other"], lead: null } },
      ]);
      const observed = choices![1].press;
      const choice = { user: OWNER, session, observed, lead: { key: "chief", standing: true }, leads: [stop.lead] };
      expect(project(facts, true, "stretch")?.[0]).toMatchObject({ kind: "turn", stop, press: observed });
      expect(project(facts, false, "stretch")?.some(c => c.kind === "turn")).toBeFalse();
      const act = { kind: "stopSession" as const, chat, key: "chief" };
      expect(() => steerPlan(act, choice, { ...observed, op: "stop" })).toThrow("turn_confirmation");
      expect(steerPlan(act, choice, { ...observed, op: "stop", confirmTurn: turn })).toMatchObject({
        target: { kind: "turn", id: turn }, variant: { kind: "stopTurn", turn },
      });
      expect(project(facts, false)?.some(item => "stop" in item && item.stop?.lead)).toBeFalse();
      expect(project({ ...facts, complete: false }, true)?.some(item => "stop" in item && item.stop)).toBeFalse();
      expect(project({ ...facts, members: [lead, wing, child, { ...survivor, scope: { ...root, chat: "foreign" } }] }, true)).toBeUndefined();
    });
    await m.produce("solo-job", true, async scope => {
      const run = "solo-job", question = "q", questionRev = "ask";
      const root = { user: OWNER, session: "solo" };
      const target = { job: run, generation, run, rev: "work" };
      const ask = { ...target, question, questionRev };
      const value = { ...jobRecord(run), scope: root, target, state: "asking", asks: { at: 100, tokens: 101, target: ask } };
      await m.app.writes.run(db => db.run("INSERT INTO job(user,id,chat,turn,started,state,value) VALUES(?,?,'',NULL,?,?,?)",
        [OWNER, run, value.started, value.state, JSON.stringify(value)]));
      const checks: (() => boolean)[] = [];
      const project = () => controls(m.app, limits, {
        scope, run, state: "active", complete: true, store: "store-solo", writer: "first",
        members: [{ id: "seat", kind: "job", scope: root, run, generation, job: run, agent: { job: run, id: "a", definition: "a" } }],
        job: { target, stamp: digest(value), stop: true },
        waiting: { rev: "w", threshold: { target: ask, text: "1", at: 11, threshold: 100, spent: 101 } },
      }, { what: "job", live: { scope: root, run, generation, what: "job" } }, "w", () => true, check => checks.push(check), () => true, false);
      const page = project();
      expect(page.choices).toMatchObject([{ kind: "job", job: run, stop: { lead: null } }]);
      expect(page.decisions).toMatchObject([{ kind: "threshold", id: question, questionRev, spent: 101, threshold: 100 }]);
      const observed = page.decisions![0].press;
      expect(steerPlan({ kind: "answerJob", job: run, question, questionRev, answer: { go: "end" } },
        { user: OWNER, session: root.session, threshold: ask, observed }, { ...observed, op: "answer" }))
        .toMatchObject({ variant: { kind: "answerJob", target: ask } });
      await m.app.writes.run(db => db.run("UPDATE job SET state='done' WHERE user=? AND id=?", [OWNER, run]));
      expect(checks[0]()).toBeFalse();
      expect(project().decisions).toBeUndefined();
    });
  } finally { await m.close(); }
});

test("only a tied, unambiguous current turn supplies the board release and ordered activity", async () => {
  const run = "work", turn = TURN;
  const root = { user: OWNER, chat, session, turn };
  const over = Promise.withResolvers<void>();
  const adapter: Run = {
    ...root, traceRun: run, id: "turn-run", generation: "adapter", lead: "assistant", target: "reply", swipe: null, kind: "new",
    status: "running", received: 1, started: 2, firstWord: 8, released: 8, finished: 10, ended: null,
    intent: null, thinking: [], withoutIntent: false, intake: null, wait: null, folder: null, usage: null,
    lookups: { searches: 0, reads: 0 }, reply: "", progress: ["1", "2".repeat(63) + "🌊"], error: null,
    stoppedBy: null, lastText: false, notGiven: [], base: "", saved: null, settled: null, held: null, mark: null,
    intentRecord: null, stop: new AbortController(), over: over.promise, firstCall: 2, leadCall: { failed: null, open: { heard: false } },
  };
  let facts: RunObservation | undefined;
  const signal = new AbortController().signal;
  const m = await fixture(true, undefined, generation, false, input => {
    input.original = async () => undefined;
    input.live = {
      activation: () => ({ lifetime: "pin", signal }),
      board: () => ({ rev: "open", waitingRev: "clear", current: () => true, read: async () => facts }),
    };
  });
  try {
    const { watches } = m.turns.harness;
    // This fixture has an enrolled trace producer but no second Stock turn
    // runner. Supply just its bounded head and empty summary page.
    let high = 1;
    let change: (() => void) | undefined;
    watches.runHeads = async (scope, id) => {
      expect(id).toBe(run);
      return { generation, scope: scope.path, epoch: scope.path.epoch, asOf: "heads", oldest: "1", high: "1",
        through: "1", more: false, gaps: [], items: [{ run, generation, state: "active", high, rev: String(high) }] };
    };
    watches.tracePage = async ({ scope }) => {
      change?.();
      return { run, generation, scope: scope.path, epoch: scope.path.epoch, asOf: "rows",
        oldest: 1, high, through: high, more: false, gaps: [], items: [] };
    };
    await m.app.writes.run(db => {
      db.run("INSERT INTO turn(user,id,chat,node,depth,kind,status,created,generation,message) VALUES(?,?,?,'node',1,'new','done',1,'adapter','reply')",
        [OWNER, turn, chat]);
      db.run("INSERT INTO path_node(user,key,turn,depth) VALUES(?,'node',?,1)", [OWNER, turn]);
      db.run("UPDATE chat SET head='node' WHERE user=? AND id=?", [OWNER, chat]);
      db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,'{}',1)", [OWNER, turn, chat, session]);
      db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,operation,state,started)
        VALUES(?,?,'piece',?,'lead','assistant','lead','working',2)`, [OWNER, turn, run]);
      m.turns.runs.put(db, adapter);
    });
    m.turns.runs.hold(adapter);
    await m.produce(run, false, async (scope, send) => {
      const agent = { id: "lead", definition: "assistant" };
      const lead: LiveSelection = { id: "one", scope: root, tag: turn, generation, run, agent, kind: "lead" };
      facts = { run, scope, store: "dock", writer: "first", state: "active", complete: true,
        members: [lead, { ...lead, id: "two", kind: "helper", agent: { ...agent, id: "b", agentLane: "blue" } },
          { ...lead, id: "three", kind: "stretch", incarnation: "one", agent: { ...agent, id: "c", key: "c", agentLane: "blue" } }],
        turn: { rev: "turn", adapterGeneration: "adapter", lead: { key: "assistant", standing: false } },
        waiting: { rev: "clear", records: [], approvals: [], player: [] },
      };
      send(1, { kind: "run_started", run: "turn", lead: "assistant" });
      send(++high, { kind: "workflow", by: "chosen", workflow: "1", phase: "1" });
      send(++high, { kind: "workflow", by: "chosen", workflow: "1", phase: "2" });
      send(++high, { kind: "workflow", by: "situation", workflow: "other", phase: "3" });
      const reads = spyOn(m.app.db, "query");
      const active = await m.read("chat");
      const release = new Set(reads.mock.calls.map(([sql]) => sql).filter(s => /SELECT t.message FROM chat|AS exact/.test(s)));
      reads.mockRestore();
      expect(release.size).toBe(2);
      const plans = [...release].flatMap(sql => m.app.db.query<{ detail: string }, null[]>("EXPLAIN QUERY PLAN " + sql)
        .all(...Array.from(sql.matchAll(/\?/g), () => null)).map(row => row.detail));
      expect(plans.some(p => p.includes("turn_run_turn"))).toBeTrue();
      expect(plans.some(p => /SCAN |TEMP B-TREE/.test(p))).toBeFalse();
      expect(active).toMatchObject({ scope: { turn }, runs: [{ generation, run, kind: "new", waits: [], asking: [],
        activity: { lead: agent.id, chosen: { workflow: "1", phase: "2", seq: 3 }, lanes: [{ lane: "blue", count: 2 }],
          progress: { line: 1, text: "2".repeat(63), truncated: true }, release: { message: "reply", at: 8, kind: "new" } } }] });
      expect(JSON.stringify(active)).not.toContain("situation");
      change = () => adapter.progress.push("4");
      await expect(m.read("chat")).rejects.toMatchObject({ status: 409 });
      change = undefined;
      const check = async () => {
        const page = await m.read("chat");
        expect(page).toMatchObject({ runs: [{ activity: { progress: { line: 2, text: "4" } } }] });
        expect(JSON.stringify(page)).not.toContain('"release":');
      };
      await m.app.writes.run(db => db.run("UPDATE turn_run SET generation='other' WHERE user=? AND id=?", [OWNER, adapter.id]));
      await check();
      await m.app.writes.run(db => {
        db.run("UPDATE turn_run SET generation='adapter' WHERE user=? AND id=?", [OWNER, adapter.id]);
        m.turns.runs.put(db, { ...adapter, id: "ambiguous", traceRun: "other" });
      });
      await check();
      await m.app.writes.run(db => {
        db.run("DELETE FROM turn_run WHERE user=? AND id='ambiguous'", [OWNER]);
        for (let i = 0; i < 50; i++) {
          db.run("INSERT INTO turn_run(user,id,turn,chat,session,trace_run,kind,status,received) VALUES(?,?,?,?,?,?,'new','done',?)",
            [OWNER, "past-" + i, turn, chat, session, "before-" + i, i + 10]);
        }
      });
      await check();
      await m.app.writes.run(db => {
        db.run("DELETE FROM turn_run WHERE user=? AND turn=? AND status='done'", [OWNER, turn]);
        db.run("UPDATE chat SET head=NULL WHERE user=? AND id=?", [OWNER, chat]);
      });
      expect(await m.read("chat")).toMatchObject({ runs: [], streamHeads: [], gaps: [{ reason: "forbidden" }, { reason: "unknown" }] });
    }, turn);
  } finally {
    over.resolve();
    await m.close();
  }
});

test("a mounted turn selection skips another active run and a chat job across discovery pages", async () => {
  const m = await fixture(true);
  const p = pageClient(m);
  let stop: (() => void) | undefined;
  try {
    await selectedTurn(m);
    const job = { ...jobRecord(), scope: { user: OWNER, session, chat } };
    await m.app.writes.run(db => db.run("INSERT INTO job(user,id,chat,turn,started,state,value) VALUES(?,?,?,NULL,?,?,?)",
      [OWNER, job.id, chat, job.started, job.state, JSON.stringify(job)]));
    const opening = firstPosition(m);
    const { posted } = await m.post();
    try {
      await Promise.race([opening, posted.then(() => { throw Error("premature"); })]);
      const { run } = m.state.enrolled!;
      const raw = replyOf(await p.client.call("GET /api/v1/chats/:chat/board", { chat }, { query: { turn: TURN } }));
      expect(raw.runs).toMatchObject([{ run, what: "talk" }]);
      const done = Promise.withResolvers<BoardWatch>();
      const views: BoardWatch[] = [];
      stop = watchTurn(p.client, chat, TURN, p.timers, watch => {
        views.push(watch);
        if (watch.problem) return done.reject(Error(watch.problem));
        if (watch.loading || !watch.model.board) return;
        if (!watch.model.board.more) done.resolve(watch);
        else if (views.length < 20) watch.next();
        else done.reject(Error("continuation"));
      }, bounds);
      const cut = (await done.promise).model.board!;
      expect(cut.gaps).toContainEqual(expect.objectContaining({ run: "on-deck", scope: { user: OWNER, chat, session: "crew", turn: TURN } }));
      for (const view of views) {
        if (!view.model.board) continue;
        expect(view.model.board).toMatchObject({ rows: [], runs: [], watermarks: [], streamHeads: [] });
        expect(view.model.board.gaps.some(g => g.run === job.id || g.run === run)).toBeFalse();
      }
      expect(p.calls.every(url => url.searchParams.get("turn") === TURN)).toBeTrue();
      expect(p.calls.filter(url => url.searchParams.has("cursor")).length).toBeGreaterThanOrEqual(2);
    } finally {
      stop?.();
      m.hold.open();
      await posted;
    }
  } finally { p.client.close(); await m.close(); }
});

test("the mounted job read omits trace and the job report cannot stand in for a failure", async () => {
  const m = await fixture(true);
  const p = pageClient(m);
  let stop: (() => void) | undefined;
  try {
    const saved = jobRecord();
    const job = { ...saved, state: "failed", target: { job: saved.id, run: saved.id, rev: "last", generation }, scope: { user: OWNER, session: "solo" }, report: "partial" };
    await m.app.writes.run(db => db.run("INSERT INTO job(user,id,chat,turn,started,state,value) VALUES(?,?,'',NULL,?,?,?)",
      [OWNER, job.id, job.started, job.state, JSON.stringify(job)]));
    const record = await p.client.call("GET /api/v1/jobs/:job/record", { job: job.id });
    expect(record.job.id).toBe(job.id);
    expect(record.job).toMatchObject({ state: "failed", report: "partial" });
    expect(record.job).not.toHaveProperty("error");
    expect(record.job).toHaveProperty("target", job.target);
    let next = Promise.withResolvers<JobWatched>();
    const errors: string[] = [];
    stop = watchJob(p.client, { id: job.id, chat: null }, watch => {
      if (watch.problem) next.reject(Error(watch.problem));
      if (watch.error) errors.push(watch.error);
      if (watch.job && watch.current()) next.resolve(watch);
    });
    expect(await next.promise).toMatchObject({ spent: job.usage, error: null, job: { state: "failed" } });
    next = Promise.withResolvers<JobWatched>();
    const initial = p.calls.length;
    await m.produce(job.id, true, async (_, send) => {
      send(1, { kind: "run_started", run: "job", lead: "assistant" }, { at: job.started });
      send(2, { kind: "call_started", call: 1, model: "one", connection: "one", messages: 1, tools: 0 },
        { at: job.started + 1 });
      send(3, { kind: "call_ended", call: 1, model: "one", usage: job.usage, text: "", stop: "error",
        ms: 1, toolCalls: [], error: "lost link" }, { at: job.started + 2 });
      expect(await next.promise).toMatchObject({ spent: job.usage, error: null, job: { state: "failed" } });
      expect(p.calls.length).toBeGreaterThan(initial);
      expect(errors).toEqual([]);
    });
    expect(p.calls.every(url => url.pathname.endsWith("/record"))).toBeTrue();
  } finally { stop?.(); p.client.close(); await m.close(); }
});

test("an unavailable trace page withholds even an enrolled stream's positions", async () => {
  const m = await fixture(true);
  const port = m.turns.env.trace;
  const stream = port.stream!;
  const opened = Promise.withResolvers<StreamPiece>();
  port.stream = piece => {
    stream(piece);
    opened.resolve(piece);
  };
  // Install before the first read. Harness binds its readers on first use.
  m.turns.harness.watches.tracePage = async ({ run, scope, generation }) => ({
    run, generation, scope: scope.path, epoch: scope.path.epoch, asOf: "rows", oldest: null,
    high: null, through: null, items: [], gaps: [], more: false, unavailable: "redacted",
  });
  try {
    const { posted } = await m.post();
    try {
      const { run } = await Promise.race([opened.promise, posted.then(() => { throw Error("ended"); })]);
      for (const denied of [await m.read("chat"), await m.read("run", undefined, m.auth, run, { chat, session, generation })]) {
        expect(denied).toMatchObject({ runs: [], rows: [], streamHeads: [], watermarks: [], gaps: [{ reason: "redacted" }] });
        expect(JSON.stringify(denied)).not.toContain(run);
      }
    } finally {
      m.hold.open();
      await posted;
    }
  } finally {
    port.stream = stream;
    await m.close();
  }
});

test("a replaced enrolled attempt never borrows the first stream's committed prefix", async () => {
  const m = await fixture(true);
  const port = m.turns.env.trace;
  const record = port.record!, stream = port.stream!;
  const opened = Promise.withResolvers<StreamPiece>();
  const advance = Promise.withResolvers<void>();
  const displaced = Promise.withResolvers<void>();
  let started: StockTraceRecord | undefined;
  let replaced: Promise<void> | undefined;
  let gap: Promise<void> | undefined;
  port.record = row => {
    if (row.event.kind === "call_started") started = structuredClone(row);
    record(row);
  };
  port.stream = piece => {
    port.stream = stream;
    stream(piece);
    stream(piece);
    // Keep the original authenticated callback. Only this test's second
    // attempt is synthetic. Stock has no stored bytes for that attempt.
    const seq = started!.seq + 1;
    const attempt = piece.attempt + 1;
    const { agent, call, generation, run, scope, path, at } = piece;
    const next = { agent, call, generation, run, scope, path, at, attempt, fromSeq: seq, toSeq: seq };
    replaced = advance.promise.then(() => {
      record({ ...started!, attempt, seq });
      const both = { ...next, text: "🌊", textAt: 0, thinking: "1🌊", thinkingAt: 0 };
      stream(both);
      stream(both);
      record(started!);
      stream({ ...next, thinking: "2", thinkingAt: 3 });
    });
    gap = displaced.promise.then(() => stream({ ...next, text: "3", textAt: 5 }));
    opened.resolve(piece);
  };
  try {
    const { posted } = await m.post();
    try {
      const piece = await Promise.race([opened.promise, posted.then(() => { throw Error("ended"); })]);
      const { run, agent, call } = piece;
      const query = { session, chat, generation };
      const exact = () => m.read("run", undefined, m.auth, run, query);
      expect(await exact()).toMatchObject({ streamHeads: [{ attempt: piece.attempt, textAt: 1, thinkingAt: 0 }] });
      const authority = m.turns.authority!;
      const read = authority.read;
      authority.read = async (auth, target, signal, call) => {
        const answer = await read(auth, target, signal, call);
        if (target.operation === "trace-page") {
          advance.resolve();
          await replaced;
        }
        return answer;
      };
      try { await expect(exact()).rejects.toMatchObject({ status: 409 }); }
      finally { authority.read = read; }
      const attempt = piece.attempt + 1;
      const head = { run, agent, call, attempt, textAt: 2, thinkingAt: 4, generation };
      expect(await exact()).toMatchObject({ streamHeads: [head] });
      expect(await m.read("chat")).toMatchObject({ streamHeads: [head] });
      const absent = await m.read("stream", undefined, m.auth, run,
        { ...query, agent, call, attempt, field: "text", from: 0, to: 2 });
      expect(absent).toMatchObject({ attempt, to: 0, unavailable: "unknown" });
      const p = pageClient(m);
      const observed = Promise.withResolvers<BoardWatch>();
      const fields = Promise.withResolvers<void>();
      const seen: URL[] = [];
      p.hold(async url => {
        if (!url.pathname.endsWith("/stream")) return;
        seen.push(url);
        if (seen.length === 2) fields.resolve();
      });
      const key = { run, generation, scope: { user: OWNER, chat, session } };
      const stop = watchRun(p.client, key, p.timers, w => {
        if (w.problem) observed.reject(Error(w.problem));
        else if (w.model.board && !w.loading) observed.resolve(w);
      }, bounds);
      try {
        const watch = await observed.promise;
        expect(watch.model.board?.streamHeads).toMatchObject([head]);
        await fields.promise;
        expect(seen.map(url => Object.fromEntries(url.searchParams))).toMatchObject([
          { ...query, agent, attempt: String(attempt), call: String(call), field: "text", from: "0", to: "2" },
          { ...query, agent, attempt: String(attempt), call: String(call), field: "thinking", from: "0", to: "4" },
        ]);
        expect(watch.streams?.get({ ...key, ...head })).toMatchObject({ text: "", thinking: "", missing: true });
        p.receive({ type: "events", chat, events: [{ chat, seq: 1, at: 1, kind: "delta", data: piece }] });
        expect(watch.streams?.get({ ...key, ...head })).toMatchObject({ text: "", thinking: "", missing: true });
        p.receive({ type: "refused", message: "forbidden" });
        expect(watch.streams?.get({ ...key, ...head })).toBeNull();
      } finally { stop(); p.client.close(); }
      displaced.resolve();
      await gap;
      expect(await m.read("chat")).toMatchObject({ runs: [], streamHeads: [], gaps: [{ reason: "unavailable" }] });
      expect(await exact()).toMatchObject({ streamHeads: [], gaps: [{ reason: "unknown" }] });
    } finally {
      m.hold.open();
      await posted;
    }
  } finally {
    port.record = record;
    port.stream = stream;
    await m.close();
  }
});

test("signed Live recovers the Stop receipt for one of two enrolled Assistant threads", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const hold = gate();
  const queued: Promise<void>[] = [];
  try {
    const config = { lumiverse: { url: null, user: OWNER } };
    const local = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
    const seed = compose(local);
    const setup = await bed.open({ areas: seed.areas, config });
    const first = seed.turns()!;
    await first.chats.place(OWNER, chat, { character: null, chat: { name: chat } });
    await setup.writes.run(() => first.store.user(OWNER).createChat({ id: chat }));
    const auth = setup.auth.answer("page", (await setup.auth.mintSession("web shell")).token, "tcp")!;
    const shared = await createRetainedThread(setup, first, auth, chat);
    const alone = await createRetainedThread(setup, first, auth, null);
    await setup.close();

    const model = scriptedModel([{ pieces: [{ hold }, { text: "1" }] }, { pieces: [{ hold }, { text: "2" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const live = compose({ ...local, retention: {
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
        record: (scope, event) => current()!.evidence.publish(scope, event),
      }),
    },
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: live.areas, config });
    const turns = live.turns()!;
    const lane = turns.authority!;
    const post = lane.post.bind(lane);
    spyOn(lane, "post").mockImplementation((...args) => {
      const result = post(...args);
      queued.push(result);
      return result;
    });
    const token = await app.auth.mintSession("web shell");
    const road = pageClient({ app, token });
    const { client } = road;
    const signal = new AbortController().signal;
    try {
      const send = async (talk: string, n: number) => {
        await client.call("POST /api/v1/talks/:talk/messages", { talk }, { body: { message }, singleAttempt: true });
        await Promise.race([model.received(n), queued[n - 1].then(() => { throw Error("ended"); })]);
      };
      await send(shared.session, 1);
      await send(alone.session, 2);
      // Compare the same peer's head before the press and after recovery.
      const peer = async () => (await client.call("GET /api/v1/talks/:talk", { talk: shared.session },
        { query: { limit: 1 } })).talk;
      const other = await peer();
      if (!other.run || other.id !== shared.session || other.chat !== chat) throw Error("missing peer");
      expect(await client.call("GET /api/v1/jobs/board", {}, { query: {} })).toMatchObject({ runs: [], gaps: [] });

      const dom = openPage();
      const height = Object.getOwnPropertyDescriptor(globalThis, "innerHeight");
      Object.defineProperty(globalThis, "innerHeight", { configurable: true, value: dom.window.innerHeight });
      const rect = PageElement.prototype.getBoundingClientRect;
      const root = document.createElement("div");
      document.body.append(root);
      PageElement.prototype.getBoundingClientRect = function () { return { ...rect.call(this), width: 1200 }; };
      const timers = handTimers();
      timers.advance(app.now());
      const route = createStore<Route>({ page: "assistant", chat: null });
      const router: UiApp = { timers, client, shell: "web", route,
        go(next) { route.set(routeOfHash(hashOf(next))); }, keptHost() { throw Error(); }, kept() { throw Error(); } };
      // One authenticated reader and one page on each side of the loss.
      const initial = Promise.withResolvers<void>();
      const renewed = Promise.withResolvers<void>();
      let returning = false;
      const opened = Promise.withResolvers<void>();
      const visible = Promise.withResolvers<unknown>();
      const settled = Promise.withResolvers<unknown>();
      const stopped = Promise.withResolvers<unknown>();
      const recovered = Promise.withResolvers<unknown>();
      road.hold(async (url, result) => {
        if (url.pathname === "/api/v1/talks/" + alone.session) opened.resolve();
        if (url.pathname === paths.reader && url.searchParams.get("session") === alone.session && url.searchParams.get("run") === route.get().at?.[2])
          (returning ? renewed : initial).resolve();
        if (route.get().page === "live" && url.pathname.endsWith("/board")) (returning ? settled : visible).resolve(result);
        if (url.pathname.endsWith("/stop")) {
          stopped.resolve(result);
          if (isRecord(result) && result.receipt) throw new RouteError(503, "unavailable");
        }
        if (url.pathname.includes("/receipts/")) recovered.resolve(result);
      });
      const flush = async () => {
        await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
        await act(() => timers.advance(100));
      };
      const button = (text: string) => dom.document.querySelectorAll("button").find(b => b.textContent === text);
      try {
        await act(() => render(h(AppContext.Provider, { value: router }, h(PageFor, { route: router.route.get() })), root));
        await flush();
        router.go({ page: "assistant", chat: null, at: [alone.session] });
        await act(() => render(h(AppContext.Provider, { value: router }, h(PageFor, { route: route.get() })), root));
        await opened.promise;
        await flush();
        const link = button(words.live);
        if (!link) throw Error("missing link");
        // The Assistant already reads this run's board for its waiting items.
        const liveStart = road.calls.length;
        await act(() => link.click());
        const { at } = router.route.get();
        expect(router.route.get()).toMatchObject({ page: "live", chat: null });
        if (!at || at[0] !== "talk" || at[1] !== alone.session || !at[2] || !at[3]) throw Error("missing thread");
        const talk = { session: alone.session, run: at[2], generation: at[3] };
        await act(() => render(h(AppContext.Provider, { value: router }, h(PageFor, { route: router.route.get() })), root));
        const [page] = await Promise.all([visible.promise, initial.promise]);
        await flush();
        expect(page).toMatchObject({ runs: [{ scope: { session: alone.session }, run: talk.run, generation: talk.generation, what: "talk", state: "active",
          source: "live", agents: [{ definition: "assistant" }] }], choices: [{ kind: "talk" }], gaps: [] });
        expect([...road.following.keys()]).toEqual([LIVE_JOBS]);
        expect(road.calls.filter(u => u.pathname === paths.jobs)).toHaveLength(1);
        const requests = () => road.calls.slice(liveStart).filter(u => u.pathname === "/api/v1/runs/" + talk.run + "/board");
        expect(requests()).toHaveLength(1);
        await expect(readBoardReader(client, { chat: null, talk: { ...talk, run: other.run } }, signal))
          .rejects.toMatchObject({ status: 503 });
        await expect(readBoardReader(client, { chat, target: { run: talk.run, generation: talk.generation,
          scope: { user: OWNER, chat, session: shared.session } } }, signal)).rejects.toMatchObject({ status: 503 });
        const stop = button(commandWords.stop);
        if (!stop || stop.disabled) throw Error("missing");
        await act(() => stop.click());
        expect(dom.document.querySelector(".rpe-command-panel")?.textContent).toContain(alone.session);
        // Lose the terminal events and reply on this one road. The
        // returning reader can rediscover the result only by receipt.
        road.interrupt(true);
        await act(() => button(commandWords.confirmKey)!.click());
        const result = await stopped.promise;
        await flush();
        expect(result).toMatchObject({ receipt: { state: "effective", requested: "stopTalk", target: alone.session } });
        await queued[1];
        expect(hold.isOpen).toBeFalse();
        returning = true;
        road.interrupt(false);
        await act(() => client.reconnect());
        const [terminal] = await Promise.all([settled.promise, renewed.promise]);
        await flush();
        await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
        if (!isRecord(result) || !isRecord(result.receipt) || typeof result.receipt.op !== "string") throw Error("missing");
        expect(await recovered.promise).toMatchObject({ receipt: result.receipt });
        expect(road.calls.filter(u => u.pathname.includes("/receipts/"))).toHaveLength(1);
        expect(terminal).toMatchObject({ runs: [{ state: "ended", run: talk.run, generation: talk.generation }], gaps: [] });
        await flush();
        expect(root.textContent).toContain(commandWords.effective);
        expect(road.calls.filter(u => u.pathname.endsWith("/stop"))).toHaveLength(1);
        const call = { auth: app.auth.answer("page", token.token, "tcp")!, user: OWNER, signal };
        const original = await lane.steering!.original(call, result.receipt.op);
        if (original?.variant.kind !== "stopTalk") throw Error("missing");
        const { run, generation, session, rev } = original.variant;
        const { epoch, attempt } = original.control;
        expect({ run, generation, session }).toEqual(talk);
        if (!isRecord(terminal) || !Array.isArray(terminal.rows)) throw Error("missing rows");
        expect(terminal.rows.filter(row => row.kind === "run_ended")).toMatchObject([{ lifecycle: { status: "stopped" } }]);
        const op = crypto.randomUUID();
        await expect(lane.steering!.choice(call, { kind: "stopTalk", run, session }, op,
          { run, chat: null, generation, epoch, attempt, rev, op })).rejects.toThrow("stale");
        expect(await lane.steering!.original(call, op)).toBeUndefined();
        expect(button(commandWords.stop)?.disabled ?? true).toBeTrue();
        expect(requests()).toHaveLength(2);
        expect(road.calls.filter(u => u.pathname === paths.reader && u.searchParams.get("run") === talk.run
          && u.searchParams.get("session") === talk.session)).toHaveLength(2);
        expect((await peer()).run).toBe(other.run);
        await act(() => button(commandWords.back)!.click());
        expect(router.route.get()).toEqual({ page: "assistant", chat: null, at: [alone.session] });
      } finally {
        await act(() => render(null, root));
        PageElement.prototype.getBoundingClientRect = rect;
        if (height) Object.defineProperty(globalThis, "innerHeight", height);
        else Reflect.deleteProperty(globalThis, "innerHeight");
        dom.close();
      }
      expect(road.following.size).toBe(0);
      const viewer = app.auth.answer("page", token.token, "tcp")!;
      const activation = await lane.read(viewer, { kind: "talk", operation: "talk-head", depth: "summary",
        session: shared.session, id: shared.session, chat }, signal, async at => turns?.env.owner?.live?.activation(at));
      expect(activation?.signal.aborted).toBeFalse();
      await app.auth.endSession(viewer.credential!.hash);
      await expect(readBoardReader(client, { chat }, signal)).rejects.toMatchObject({ status: 401 });
      const closing = app.close();
      expect(activation?.signal.aborted).toBeTrue();
      await closing;
      expect(hold.isOpen).toBeFalse();
    } finally { road.client.close(); await app.close(); }
  } finally {
    hold.open();
    await Promise.allSettled(queued);
    try { await bed.remove(); } finally { lock.release(); }
  }
});
