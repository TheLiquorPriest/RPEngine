// §5.3. Mount the same lane as the authority fixture without opening a listener.
import { expect, spyOn, test } from "bun:test";
import type { App } from "../../src/app";
import { compose } from "../../src/app/compose";
import { bindAuthority, type AuthorityMount } from "../../src/turn/authority";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { digest } from "../../src/turn/evidence/scope";
import { makeBed, OWNER } from "../app/helpers";
import { jobRecord, TURN } from "./usage-rig";

const chat = "ship";
const session = "thread";
const generation = "season";
const paths = { chat: "/api/v1/chats/:chat/board", jobs: "/api/v1/jobs/board", run: "/api/v1/runs/:run/board" };

async function fixture(enabled: boolean) {
  const bed = await makeBed();
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); } });
  const state = { barred: true, generation, writer: "first" };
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
    async hold() { throw Error("unexpected"); },
  };
  const areas = composition.areas.map(area => !enabled || area.name !== "turn" ? area : { ...area, async mount(at: App) {
    await at.writes.run(db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name='effect_open'").get()) db.exec(EVIDENCE_STEP.sql);
    });
    bindAuthority(at, input);
    await area.mount!(at);
  } });
  try {
    const app = await bed.open({ areas, config: { lumiverse: { url: null, user: OWNER } } });
    const turns = composition.turns()!;
    await app.writes.run(db => {
      turns.store.user(OWNER).createChat({ id: chat });
      db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, session, chat, 30]);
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
    return { app, turns, state, auth, read, close: () => bed.remove() };
  } catch (error) {
    await bed.remove();
    throw error;
  }
}

test("admitted chat and job cuts recheck the mounted grant, writer, generation and page credential", async () => {
  const m = await fixture(true);
  try {
    const queries = spyOn(m.app.db, "query");
    expect(await m.read("chat")).toMatchObject({ scope: { branch: chat }, runs: [], gaps: [] });
    expect(await m.read("jobs")).toMatchObject({ scope: { space: "bay" }, runs: [], gaps: [] });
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
    expect(await m.read("chat")).toMatchObject({ rows: [], gaps: [{ run: "on-deck", scope: { session: "crew", turn: TURN } }] });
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
