// §5.3. Real route declarations, store indexes and pre-index logs. The paired
// host ports have separate reader and writer generations in these fixtures.
import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { dirname, join } from "node:path";
import type { Ref, RunScope, RunView, TraceSummary, TrustedRunScope } from "rp-harness/contract";
import { RouteTable } from "../../src/app/routes";
import type { BoardRead } from "../../src/shared/board";
import { TURN_TRACE } from "../../src/tree";
import { boardRoutes } from "../../src/turn/board-routes";
import type { BoardBinding, ReadTarget } from "../../src/turn/board/binding";
import { type BoardSources, size } from "../../src/turn/board/read";
import { EvidenceError } from "../../src/turn/evidence/scope";
import { callRoute } from "../app/call";
import { AUTHOR, CHAT, JOB, jobRecord, LEAD_1, RUN, SCOPE, SESSION, T0, TURN, turnRecords, usagePages, USER } from "./usage-rig";

const exact = { chat: CHAT, session: SESSION, turn: TURN, generation: "first" };
const params = { run: RUN };
const ref: Ref = { space: "port", kind: "trace", id: "row", rev: "r1", digest: "r1" };
const body = "a🌊".repeat(20_000);
const old = "run-old";
const other = "run-other";

async function mounted() {
  const f = await usagePages();
  const { db } = f.b;
  const folder = dirname(db.filename);
  const stored = join(folder, "detail");
  const limits = { boardReadRows: 2, boardReadBytes: 8192, traceShownChars: 2 };
  const state = { branch: "east", closed: false, permitted: true, current: true, wrong: false, calls: 0, details: 0 };
  const live: RunView = {
    scope: SCOPE, run: RUN, generation: "second", rev: "v2", what: "turn", started: T0, held: true, holds: ["lane", "turn"],
    agents: [AUTHOR], sessions: [], asking: [{ run: RUN, agent: AUTHOR, state: "open", call: "ask", id: "q", at: T0, rev: "v1", text: "a🌊" }],
  };
  const solo: RunScope = { user: USER, session: "session-solo" };
  const job = jobRecord();
  const rights = new Map<string, RunScope>([[RUN, SCOPE], [other, SCOPE], [old, SCOPE], [JOB, job.scope], ["solo", solo], ["empty", SCOPE]]);
  let onScan: ((signal: AbortSignal) => void) | undefined;
  const reads: ReadTarget[] = [];
  const path = () => ({ space: "port", epoch: "e1", branch: state.branch });
  const binding: BoardBinding = {
    limits,
    async snapshot(auth, q, signal) {
      if (auth.user !== USER || !state.permitted || q.chat && q.chat !== CHAT) throw new EvidenceError("forbidden");
      const at = path();
      return {
        path: at, asOf: "cut", waitingRev: "w3", turn: q.chat ? TURN : undefined,
        current: () => state.current && !signal.aborted && state.branch === at.branch,
        callerGeneration: async () => "reader",
        active: async after => q.chat && !after && !state.closed ? { view: live, key: "1" } : null,
        async project(scope, run, generation) {
          if (run === old) return { what: "turn", legacy: { generation: "old", revision: "folder" } };
          if (run === RUN && generation === "second" && !state.closed) return {
            what: "turn", live, streams: [{ run, generation, scope: SCOPE, agent: AUTHOR.id, call: 1, attempt: 2, textAt: 9, thinkingAt: 3 }],
          };
          if (generation && generation !== "first" && generation !== "second") return null;
          return { what: scope.session === SESSION ? "turn" : "job", sessions: [], ended: T0 + 1, usage: LEAD_1, previousRun: old };
        },
      };
    },
    authority: {
      async read(auth, target, signal, call) {
        reads.push(target);
        const place = rights.get(target.id);
        if (!place || !state.permitted || auth.user !== USER || target.run !== target.id || target.kind !== "run"
          || target.chat !== (place.chat ?? null) || target.session !== place.session || target.turn !== place.turn
          || target.generation !== target.rev || !target.generation) throw new EvidenceError("forbidden");
        signal.throwIfAborted();
        const identity = { host: "dock", principal: USER, generation: "reader", path: path(), grant: { ...ref, id: "hidden" } };
        const scope: TrustedRunScope = place.chat === undefined ? { ...identity, ...place, chat: undefined } : { ...identity, ...place };
        return call(scope);
      },
    },
  };
  const sources: BoardSources = {
    db, trace: { legacyFolder: async () => folder },
    watches: {
      async runHeads(scope, run, req) {
        const generation = req.cursor ? "second" : "first";
        const again = run === RUN && !req.cursor;
        return {
          generation: scope.generation, scope: scope.path, epoch: scope.path.epoch, asOf: "heads",
          oldest: "first", high: "second", through: generation, gaps: [],
          items: run === "empty" ? [] : [{ run, generation, state: generation === "second" && !state.closed ? "active" : "ended", high: 3, rev: "head" }],
          ...(again ? { more: true, next: "heads-2" } : { more: false }),
        };
      },
      async tracePage({ scope, run, generation }, req) {
        state.calls++;
        if (!req.signal || req.scan! > limits.boardReadRows || req.bytes! > limits.boardReadBytes || req.fields !== "summary"
          || scope.generation !== "reader" || scope.generation === generation) throw new Error("query");
        onScan?.(req.signal);
        const start = req.cursor ? Number(req.cursor) : req.after ?? 0;
        const through = Math.min(3, req.at ?? 3, start + (req.scan ?? 1));
        const items: TraceSummary[] = [];
        for (const seq of [1, 3]) {
          if (seq <= start || seq > through || req.agent && req.agent !== AUTHOR.id || req.seqs && !req.seqs.includes(seq)) continue;
          items.push({ run, seq, agent: AUTHOR, at: T0, kind: "call_ended", call: 1, attempt: 2, usage: LEAD_1,
            gist: "a🌊", detail: ref, truncated: [{ field: "text", size: body.length, ref }] });
        }
        return {
          generation: state.wrong ? "elsewhere" : generation, run, scope: scope.path, epoch: scope.path.epoch, asOf: "trace",
          oldest: 1, high: 3, through, items, gaps: start < 2 && through >= 2 ? [{ from: 2, to: 3, reason: "unknown" }] : [],
          ...(through < Math.min(3, req.at ?? 3) ? { more: true, next: String(through) } : { more: false }),
        };
      },
      async streamRange({ scope, run, generation }, agent, call, attempt, field, from, to, budget) {
        if (!budget?.signal) throw new Error("signal");
        return { scope: scope.path, epoch: scope.path.epoch, run, generation, agent, call, attempt, field, revision: "stream",
          from, to, missing: [{ from, to }] };
      },
    },
    evidence: {
      async range(scope, target, field, req) {
        state.details++;
        if (target !== ref || req.from && req.cursor !== "more" || !req.signal) throw new Error("detail");
        const to = Math.min(req.from + 3, req.to);
        const piece = await Bun.file(stored).slice(2 * req.from, 2 * to).arrayBuffer();
        const chunk = { scope: scope.path, epoch: scope.path.epoch, generation: "first", field, revision: target.rev,
          from: req.from, to, total: body.length, text: Buffer.from(piece).toString("utf16le"), missing: [] };
        return to < req.to ? { ...chunk, next: to, cursor: "more" } : chunk;
      },
    },
  };
  const routes = boardRoutes(sources, binding);
  const table = new RouteTable();
  table.add("turn", routes);
  const [chat, jobs, run, whole, range, stream] = routes;
  return {
    f, db, limits, state, reads, sources, chat, jobs, run, whole, range, stream, folder,
    async seed() {
      for (const id of [RUN, other]) await f.played({ id, traceRun: id, turn: TURN, received: T0 });
      for (const [id, scope, started] of [[JOB, job.scope, T0 + 2], ["solo", solo, T0]] as const) {
        await f.b.writes.run(writer => writer.run("INSERT INTO job (user,id,chat,turn,started,state,value) VALUES (?,?,?,?,?,?,?)",
          [USER, id, scope.chat ?? "", scope.turn ?? null, started, "done", JSON.stringify({ ...job, id, scope })]));
      }
    },
    scanning(fn: (signal: AbortSignal) => void) { onScan = fn; },
    async reopen() {
      await Bun.write(stored, Buffer.from(body, "utf16le"));
      await f.b.writes.close();
      const file = db.filename;
      db.close();
      state.closed = true;
      sources.db = new Database(file, { readonly: true });
    },
    async close() {
      if (state.closed) sources.db.close();
      await f.b.close();
    },
  };
}

async function collect(read: (cursor?: string) => Promise<BoardRead>) {
  const pages: BoardRead[] = [];
  do {
    const page = await read(pages.at(-1)?.next);
    pages.push(page);
    expect(size(page)).toBeLessThanOrEqual(8192);
    expect(page.rows.length).toBeLessThanOrEqual(2);
    expect(pages.length).toBeLessThan(25);
  } while (pages.at(-1)?.more);
  return pages;
}

test("mounted boards seek tied runs and jobs, keeping active and historic generations and watermarks apart", async () => {
  const m = await mounted();
  try {
    await m.seed();
    const queries = spyOn(m.db, "query");
    const chat = await collect(cursor => callRoute(m.chat, { user: USER, params: { chat: CHAT }, query: cursor ? { cursor } : {} }));
    const jobs = await collect(cursor => callRoute(m.jobs, { user: USER, query: cursor ? { cursor } : {} }));
    const sql = new Set(queries.mock.calls.map(([sql]) => sql));
    queries.mockRestore();
    const plans = [...sql].flatMap(stmt => m.db.query<{ detail: string }, null[]>("EXPLAIN QUERY PLAN " + stmt)
      .all(...Array.from(stmt.matchAll(/\?/g), () => null)).map(row => row.detail));
    expect(m.reads.filter(t => t.operation === "run-heads")).toHaveLength(7);
    expect(plans.some(p => p.includes("turn_run_turn"))).toBeTrue();
    expect(plans.some(p => p.includes("job_by_start"))).toBeTrue();
    expect(plans.some(p => /SCAN |TEMP B-TREE/.test(p))).toBeFalse();
    // The producer names the second generation. Discovery must pass the
    // first head without publishing its identity as current.
    expect(chat[0]).toMatchObject({ activeComplete: false, runs: [], rows: [], gaps: [], more: true });
    expect([...chat.slice(1), ...jobs].every(p => p.activeComplete === undefined)).toBeTrue();
    expect(chat[1]?.runs[0]).toMatchObject({ source: "live", held: true, holds: ["lane", "turn"], asking: [{ preview: "a", size: 3 }] });
    expect(chat[1]?.streamHeads[0]).toMatchObject({ attempt: 2, textAt: 9, thinkingAt: 3 });
    expect(chat[0]?.waitingRev).toBe("w3");
    expect(chat.flatMap(p => p.rows.map(r => [r.run, r.generation, r.seq]))).toEqual(
      [[RUN, "second"], [RUN, "first"], [other, "first"], [JOB, "first"]].flatMap(([run, generation]) => [[run, generation, 1], [run, generation, 3]]));
    expect(chat.flatMap(p => p.gaps)).toHaveLength(4);
    expect(chat[1]?.watermarks[0]).toMatchObject({ high: 3, through: 1, generation: "second" });
    expect(chat.flatMap(p => p.runs).find(r => r.source === "history")).toMatchObject({ usage: LEAD_1, sessions: [], previousRun: old });
    expect(jobs.flatMap(p => p.rows.map(r => r.run))).toEqual(["solo", "solo"]);
    expect(JSON.stringify([chat, jobs])).not.toContain("hidden");
    expect(m.state.details).toBe(0);
    // A generation discovery leaves one slot for the first trace scan.
    expect(m.state.calls).toBe(13);
  } finally { await m.close(); }
});

test("empty filters advance by scan, continuation binds branch and query, missing or foreign work cannot widen", async () => {
  const m = await mounted();
  try {
    const get = (query: Record<string, string>) => callRoute(m.run, { user: USER, params, query });
    const page = await get({ ...exact, agent: "none" });
    expect(page.rows).toEqual([]);
    expect(page.watermarks[0]?.through).toBe(2);
    expect(page.gaps[0]).toMatchObject({ from: 2, to: 3 });
    expect((await get({ ...exact, agent: "none", cursor: page.next! })).watermarks[0]?.through).toBe(3);
    await expect(get({ ...exact, cursor: page.next! })).rejects.toMatchObject({ status: 409 });
    m.state.branch = "west";
    await expect(get({ ...exact, agent: "none", cursor: page.next! })).rejects.toMatchObject({ status: 409 });
    await expect(get({ ...exact, session: "foreign" })).rejects.toMatchObject({ status: 403 });
    const { generation, ...query } = exact;
    const empty = await callRoute(m.run, { user: USER, params: { run: "empty" }, query });
    expect(empty.gaps[0]?.reason).toBe("absent");
    expect(m.state.calls).toBe(2);
    m.limits.boardReadBytes = 1000;
    const small = await get(exact);
    if (small.next) expect((await get({ ...exact, cursor: small.next })).more).toBeFalse();
    expect(small.gaps[0]?.reason).toBe("oversize");
    expect(size(small)).toBeLessThanOrEqual(m.limits.boardReadBytes);
    m.limits.boardReadBytes = 8192;
    m.state.wrong = true;
    await expect(get(exact)).rejects.toMatchObject({ status: 409 });
    m.state.permitted = false;
    await expect(get(exact)).rejects.toMatchObject({ status: 403 });
    await expect(callRoute(boardRoutes(m.sources)[2], { user: USER, params, query: exact })).rejects.toMatchObject({ status: 503 });
  } finally { await m.close(); }
});

test("after close a large field stays lazy, with distinct leases for the summary, immutable detail and call attempt", async () => {
  const m = await mounted();
  try {
    await m.seed();
    await m.reopen();
    const chat = await collect(cursor => callRoute(m.chat, { user: USER, params: { chat: CHAT }, query: cursor ? { cursor } : {} }));
    expect(chat.flatMap(p => p.runs).every(r => r.source === "history")).toBeTrue();
    expect(chat.flatMap(p => p.rows.filter(r => r.run === RUN).map(r => r.generation))).toEqual(["first", "first", "second", "second"]);
    m.limits.traceShownChars = 0;
    const page = await callRoute(m.whole, { user: USER, params, query: { ...exact, seqs: "3" } });
    expect(page.rows.map(r => r.seq)).toEqual([3]);
    expect(page.rows[0]?.truncated?.[0]?.size).toBe(body.length);
    expect(page.rows[0]?.gist).toBeUndefined();
    expect(size(page)).toBeLessThan(m.limits.boardReadBytes);
    expect(m.state.details).toBe(0);
    const base = { ...exact, seq: 3, rev: ref.rev, field: "text", from: 0, to: 6 };
    const detail = (q = {}) => callRoute(m.range, { user: USER, params, query: { ...base, ...q } });
    expect((await detail({ rev: "stale" })).unavailable).toBe("stale");
    expect((await detail({ seq: 2 })).unavailable).toBe("unknown");
    const one = await detail();
    const two = await detail({ from: one.next, cursor: one.cursor });
    expect([one.text, two.text]).toEqual(["a🌊", "a🌊"]);
    expect(m.state.details).toBe(2);
    expect(m.reads.at(-1)).toMatchObject({ depth: "detail", operation: "trace-detail", parts: ref, generation: "first" });
    const stream = await callRoute(m.stream, { user: USER, params, query: { ...exact, field: "thinking", from: 2, to: 4,
      agent: AUTHOR.id, call: 1, attempt: 2 } });
    expect(stream.missing).toEqual([{ from: 2, to: 4 }]);
    expect(m.reads.at(-1)?.parts).toEqual([AUTHOR.id, 1, 2]);
    await expect(callRoute(m.whole, { user: USER, params, query: { ...exact, seqs: "1,2,3" } })).rejects.toMatchObject({ status: 400 });
    const cancel = new AbortController();
    m.scanning(signal => { if (signal === cancel.signal) cancel.abort(); });
    await expect(m.run.handle({ auth: { user: USER, listener: "tcp", credential: null, access: "page" }, signal: cancel.signal,
      user: USER, params, query: exact, body: undefined })).rejects.toThrow();
    expect(cancel.signal.aborted).toBeTrue();
  } finally { await m.close(); }
});

test("pre-index logs reopen one bounded slab at a time and report missing, changed, torn and oversize data", async () => {
  const m = await mounted();
  try {
    m.limits.boardReadRows = 1;
    const file = join(m.folder, TURN_TRACE);
    const log = turnRecords({ run: old });
    const get = (cursor?: string) => callRoute(m.run, { user: USER, params: { run: old },
      query: { ...exact, generation: "old", ...(cursor ? { cursor } : {}) } });
    expect((await get()).gaps[0]?.reason).toBe("absent");
    const lines = [log[0], log[2]].map(r => JSON.stringify(r) + "\n").join("");
    await Bun.write(file, lines);
    const first = await get();
    expect(first.rows[0]?.seq).toBe(1);
    const next = await get(first.next);
    expect(next.gaps[0]).toMatchObject({ from: 2, to: 3 });
    expect(next.rows[0]?.seq).toBe(3);
    const whole = await callRoute(m.whole, { user: USER, params: { run: old }, query: { ...exact, generation: "old", seqs: "1" } });
    expect(whole.gaps[0]?.reason).toBe("unavailable");
    await Bun.write(file, lines + "{");
    expect((await get(first.next)).gaps[0]?.reason).toBe("stale");
    const torn = await collect(get);
    expect(torn.at(-1)?.gaps[0]?.reason).toBe("unreadable");
    await Bun.write(file, body + "\n");
    const huge = await get();
    expect(huge.gaps[0]?.reason).toBe("oversize");
    expect(huge.more).toBeFalse();
    expect(m.state.calls).toBe(0);
  } finally { await m.close(); }
});

test("range coverage rejects inconsistent material, malformed holes and stale or revoked reads", async () => {
  const m = await mounted();
  try {
    const query = { ...exact, agent: AUTHOR.id, call: 1, attempt: 2, field: "text", from: 1, to: 5 };
    const get = () => callRoute(m.stream, { user: USER, params, query });
    const original = m.sources.watches.streamRange!;
    for (const fragment of [
      { text: "", missing: [] }, { missing: [] }, { text: "word", missing: [{ from: 1, to: 5 }] },
      { missing: [{ from: 0, to: 5 }] }, { missing: [{ from: 1, to: 6 }] },
      { missing: [{ from: 1, to: 3 }, { from: 2, to: 5 }] },
      { missing: [{ from: 1, to: 2 }, { from: 3, to: 5 }] },
      { missing: [{ from: 1, to: 1 }, { from: 1, to: 5 }] },
      { missing: [{ from: 1, to: 4.5 }] }, { text: "word", missing: [], total: 3 },
      { text: "wo", missing: [], to: 3 }, { text: "w\uD800rd", missing: [] },
    ]) {
      m.sources.watches.streamRange = async (...args) => ({ ...await original(...args), ...fragment });
      expect((await get()).unavailable).toBe("unreadable");
    }
    for (const bound of ["from", "to"]) {
      m.sources.watches.streamRange = async (...args) => {
        const result = await original(...args);
        Reflect.deleteProperty(result.missing[0]!, bound);
        return result;
      };
      expect((await get()).unavailable).toBe("unreadable");
    }
    m.sources.watches.streamRange = async (...args) => {
      const result = await original(...args);
      m.state.current = false;
      return result;
    };
    await expect(get()).rejects.toMatchObject({ status: 409 });
    m.state.current = true;
    m.scanning(() => { m.state.current = false; });
    await expect(callRoute(m.range, { user: USER, params, query: { ...exact, seq: 1, rev: ref.rev,
      field: "text", from: 0, to: 3 } })).rejects.toMatchObject({ status: 409 });
    expect(m.state.details).toBe(0);
  } finally { await m.close(); }
});

test("a one-slot scan separates head discovery and refuses unbounded omissions and continuation", async () => {
  const m = await mounted();
  try {
    m.limits.boardReadRows = 1;
    const { generation, ...query } = exact;
    const small = await callRoute(m.range, { user: USER, params, query: { ...exact, seq: 1, rev: ref.rev,
      field: "text", from: 0, to: 3 } });
    expect(small.unavailable).toBe("overloaded");
    expect(m.state.details).toBe(0);
    const first = await callRoute(m.run, { user: USER, params, query });
    expect(m.state.calls).toBe(0);
    expect(first.more).toBeTrue();
    const second = await callRoute(m.run, { user: USER, params, query: { ...query, cursor: first.next! } });
    expect(second.rows.map(row => row.seq)).toEqual([1]);
    expect(m.state.calls).toBe(1);
    const read = m.sources.watches.tracePage!;
    m.sources.watches.tracePage = async (...args) => ({
      ...await read(...args), gaps: Array.from({ length: 10 }, () => ({ from: 1, to: 2, reason: "unknown" as const })),
    });
    const overflow = await callRoute(m.run, { user: USER, params, query: exact });
    expect(overflow.rows).toEqual([]);
    expect(overflow.gaps.map(gap => gap.reason)).toEqual(["overloaded"]);
    const stream = m.sources.watches.streamRange!;
    m.sources.watches.streamRange = async (...args) => ({ ...await stream(...args), to: 2, missing: [{ from: 1, to: 2 }],
      next: 2, cursor: "c".repeat(m.limits.boardReadBytes) });
    const part = await callRoute(m.stream, { user: USER, params, query: { ...exact, agent: AUTHOR.id, call: 1, attempt: 2,
      field: "text", from: 1, to: 4 } });
    expect(part.unavailable).toBe("oversize");
    expect(part.cursor).toBeUndefined();
  } finally { await m.close(); }
});

test("active discovery reveals no labels when the selected generation loses trace access", async () => {
  const m = await mounted();
  try {
    const read = m.sources.watches.tracePage!;
    m.sources.watches.tracePage = async (...args) => ({ ...await read(...args), items: [], gaps: [],
      more: false, next: undefined, unavailable: "forbidden" });
    const get = (cursor?: string) => callRoute(m.chat, { user: USER, params: { chat: CHAT }, query: cursor ? { cursor } : {} });
    const first = await get();
    expect(first.more).toBeTrue();
    const denied = await get(first.next);
    expect(denied.gaps).toEqual([{ reason: "forbidden" }]);
    expect(denied).toMatchObject({ runs: [], rows: [], streamHeads: [], watermarks: [] });
    expect(JSON.stringify(denied)).not.toContain(RUN);
    expect(JSON.stringify(denied)).not.toContain(SESSION);
  } finally { await m.close(); }
});
