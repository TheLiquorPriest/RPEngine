// CORE §§1–10 and API §1. Exercise actual plane crossings, leased heaps and the PostgreSQL template.
import { testLimitMs } from "../../scripts/test/limits";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bundleServer } from "../../scripts/build";
import { int, str } from "@earendil-works/pi-schema";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { probePgVector } from "rp-harness";
import {
  ActorWorkerPool, BlueprintWorkerPool, BoundedLru, KernelSupervisor, PlaneHierarchyError,
  TerminalWorkerPool, TrackedTimerRegistry, AsyncDisposableHandle, DisposableHandle,
  assertDownwardPlaneCall, decodeIpcPayload, defineAsyncOp, defineSyncOp, deserializeStructuredError,
  encodeIpcPayload, serializeStructuredError, type BlueprintCall,
} from "../../src/supervisor";
import { ensureHalfvecPartitionTable, ensureRpeV5Schema, RPE_V5_CORE_TABLES } from "../../src/kernel/ddl";
import { kernelValidators, makeApiError, type ApiErrorCode } from "../../src/kernel/types";
import {
  Xoshiro128StarStar, applySovereigntyGravity, deriveDeterministicSeed, pickFrom, rollDiceNotation,
} from "../../src/kernel/sovereignty/prng";
import { openV5TestDb } from "../helpers/pg-v5";
import { actor, actorTitle, blueprint, checksum, terminal } from "./operations";

const guard: BlueprintCall = {
  blueprintId: "weather", hookOrVerb: "beforeEvent", worldClockMs: 42.25, seed: 1n,
  source: "[Date.now(), Math.random(), typeof process, typeof Bun, typeof fetch, Object.isFrozen(Array.prototype)]",
};
const expected = [42.25, new Xoshiro128StarStar(1n).nextFloat(), "undefined", "undefined", "undefined", true];
const actorLimits = { maxActors: 2, idleTtlMs: 5000, maxRssMiB: 4096, heartbeatMs: 1000 };

describe("plane declarations, budgets and dispatch", () => {
  test("separate release workers execute rpe.js operations, PostgreSQL writes and both WASM engines", async () => {
    const out = await mkdtemp(join(tmpdir(), "rpe-planes-"));
    try {
      await bundleServer(out, "test");
      const ops = await import(pathToFileURL(join(out, "rpe.js")).href);
      const workerUrl = (plane: string) => pathToFileURL(join(out, "workers", plane + "-worker-entry.js"));
      await using db = await openV5TestDb();
      await using supervisor = new KernelSupervisor({
        actors: { ...actorLimits, workerUrl: workerUrl("actor") },
        terminal: { workerUrl: workerUrl("terminal") }, blueprint: { workerUrl: workerUrl("blueprint") },
      });
      const base = { db: db.connectionUrl, w: "island", b: "island:main", method: "POST",
        viewer: { principalKind: "owner", veilPolicy: "open" } };
      await supervisor.dispatch(ops.apiTerminal, { ...base, path: "/worlds", params: {},
        input: { title: "Island" }, session: "island-session" });
      await supervisor.dispatch(ops.apiActor, { ...base, path: "/worlds/:worldId/branches/:branchId/realities",
        params: { worldId: base.w, branchId: "main" }, input: { expectedHeadSeq: 0, realityId: "tide", label: "Tide" } },
        { actorKey: base.b });
      const [row] = await db.sql`SELECT label FROM rpe_v5.rpe_reality WHERE branch_id=${base.b} AND reality_id='tide'`;
      expect(row?.label).toBe("Tide");
      const pose = { realityId: "tide", placeId: "port" };
      expect(await supervisor.dispatch(ops.solveActorSensoryEnvelope, {
        source: pose, listener: pose, portals: [], voice: "normal_speech",
      }, { actorKey: base.b })).toMatchObject({ clarity: "clear" });
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      expect(await supervisor.dispatch(ops.fitVaultImage, { bytes: new Uint8Array(Buffer.from(png, "base64")),
        mimeType: "image/png", maxWidth: 2, maxHeight: 2, maxBytes: 4096, thumbnailSize: 1 }))
        .toMatchObject({ width: 1, height: 1, thumb: expect.any(Uint8Array) });
      expect(await supervisor.dispatch(ops.branchBaseSnapshot, {
        worldId: base.w, branchId: base.b, connectionUrl: db.connectionUrl,
      })).toMatchObject({ atStateSeq: 1, atTurnSeq: 0 });
      await using actors = new ActorWorkerPool({ ...actorLimits, workerUrl: workerUrl("actor") });
      await using lease = await actors.lease("guard");
      expect(await lease.value.guard(guard)).toEqual(expected);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, Math.max(45_000, testLimitMs));

  test("rejects over-budget specs, promises, invalid inputs and measured overruns", async () => {
    const spec = { name: "read", plane: "control-main", inputSchema: int(), maxSyncCpuMs: 2 } as const;
    expect(() => defineSyncOp({ ...spec, maxSyncCpuMs: 2.1, fn: () => 1 })).toThrow("maxSyncCpuMs");
    // @ts-expect-error A promise result must also be rejected by TypeScript.
    expect(() => defineSyncOp({ ...spec, fn: async () => 1 })).toThrow("Promise");
    await using supervisor = new KernelSupervisor();
    const op = supervisor.registerSyncOp(defineSyncOp({ ...spec, fn: (ctx, n) => n * 2 }));
    expect(supervisor.runSync(op, 12)).toBe(24);
    expect(() => supervisor.runSync("read", "bad")).toThrow("schema");
    expect(() => supervisor.registerSyncOp(op)).toThrow("Duplicate");
    const disguised = defineSyncOp({ ...spec, fn: (): unknown => Promise.resolve(1) });
    expect(() => supervisor.runSync(disguised, 2)).toThrow("Promise");
    const blocking = defineSyncOp({ ...spec, fn() {
      const until = performance.now() + 4;
      while (performance.now() < until) { /* occupy this tick */ }
      return 1;
    } });
    expect(() => supervisor.runSync(blocking, 1)).toThrow();
    expect(() => supervisor.runSync(checksum, new Uint8Array())).toThrow(PlaneHierarchyError);
  });

  test("validates before invocation, honors caller cancellation and caps nested deadlines", async () => {
    await using supervisor = new KernelSupervisor();
    let ran = 0;
    let signal: AbortSignal | undefined;
    const read = supervisor.registerAsyncOp(defineAsyncOp({
      plane: "control-main", name: "wait", inputSchema: str(), timeoutMs: 1000, maxInputBytes: 5, memoryBudgetMiB: 7,
      async fn(ctx, input) {
        ran++;
        signal = ctx.signal;
        if (input === "wait") await new Promise<void>(resolve => ctx.signal.addEventListener("abort", () => resolve()));
        return [ctx.memoryBudgetMiB, ctx.deadlineAtMs];
      },
    }));
    await expect(supervisor.runAsync("wait", 12)).rejects.toThrow("schema");
    await expect(supervisor.runAsync(read, "雪雪")).rejects.toThrow("maxInputBytes");
    await expect(supervisor.runAsync(read, "ok", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(ran).toBe(0);
    const deadlineAtMs = Date.now() + 500;
    expect(await supervisor.runAsync(read, "ok", { deadlineAtMs })).toEqual([7, deadlineAtMs]);
    await expect(supervisor.runAsync(read, "wait", { timeoutMs: 10 })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(signal?.aborted).toBeTrue();
    const controller = new AbortController();
    const pending = supervisor.runAsync(read, "wait", { signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(signal?.aborted).toBeTrue();
    expect(supervisor.resources()["control-main"].activeTasks).toBe(0);
  });

  test("depth-2 is terminal including direct pool construction", async () => {
    for (const caller of ["worker-terminal", "worker-blueprint"] as const) {
      for (const target of ["control-main", "worker-actor", "worker-terminal", "worker-blueprint"] as const) {
        expect(() => assertDownwardPlaneCall(caller, target)).toThrow(PlaneHierarchyError);
      }
    }
    expect(() => assertDownwardPlaneCall("worker-actor", "worker-actor")).toThrow(PlaneHierarchyError);
    await using supervisor = new KernelSupervisor();
    await expect(supervisor.dispatch(terminal, { n: -3 })).rejects.toMatchObject({ name: "PlaneHierarchyError" });
    await expect(supervisor.dispatch(terminal, { n: -4 })).rejects.toMatchObject({ name: "PlaneHierarchyError" });
    await expect(supervisor.dispatch(blueprint, "forbidden")).rejects.toMatchObject({ name: "PlaneHierarchyError" });
  });

  test("real direct, nested and Chord dispatch preserve caller deadline and actor key", async () => {
    const telemetry = new InMemoryTelemetryContext();
    await using supervisor = new KernelSupervisor({ telemetry });
    supervisor.registerAsyncOp(actor);
    expect(supervisor.resources()["worker-actor"]?.spawned).toBe(0);
    const deadlineAtMs = Date.now() + 2000;
    const result = await supervisor.dispatch("actor", { n: 7 }, { actorKey: "room-1", deadlineAtMs });
    expect(result).toEqual({ key: "room-1", main: false, deadlineAtMs,
      result: { value: 49, plane: "worker-terminal", main: false, deadlineAtMs } });
    expect(supervisor.resources()["worker-terminal"]?.completed).toBe(1);
    const child = supervisor.dispatch(actor, { n: -2 }, { actorKey: "room-1" }).catch(e => e);
    const until = Date.now() + 1000;
    while (!supervisor.resources()["worker-terminal"]?.tasks.length && Date.now() < until) await Bun.sleep(5);
    const childTask = supervisor.resources()["worker-terminal"]!.tasks[0];
    expect(childTask).toMatchObject({ actorKey: "room-1", name: "terminal" });
    expect(await supervisor.cancel(childTask.id)).toBeTrue();
    expect(await child).toMatchObject({ name: "AbortError" });
    expect(await supervisor.dispatch(blueprint, "Date.now()")).toBe(23);
    expect(supervisor.resources()["worker-blueprint"].completed).toBe(1);
    const data = new Uint8Array(70_000).fill(2);
    const digest = Bun.hash(data);
    expect(await supervisor.dispatch(checksum, data)).toMatchObject({ digest, main: false, active: true });
    expect(data.byteLength).toBe(0);
    const running = supervisor.dispatch(terminal, { n: -2 });
    await Bun.sleep(5);
    const task = supervisor.resources()["worker-terminal"]!.tasks[0];
    expect(await supervisor.cancel(task.id)).toBeTrue();
    await expect(running).rejects.toThrow();
    expect(telemetry.getSpans().some(span => span.name === "rpe.kernel.dispatch")).toBeTrue();
    await supervisor.close();
    await expect(supervisor.dispatch(terminal, { n: 1 })).rejects.toThrow();
  });
});

describe("ownership", () => {
  test("LRU updates recency and size on replacement and enforces both capacities", () => {
    const cache = new BoundedLru<string, string>({ maxBytes: 6, maxEntries: 2 });
    cache.set("a", "123");
    cache.set("b", "22");
    expect(cache.get("a")).toBe("123");
    cache.set("c", "x");
    expect(cache.has("b")).toBeFalse();
    cache.set("c", "雪!");
    expect(cache.stats()).toMatchObject({ bytes: 4, entries: 1, evictions: 2 });
    expect(cache.get("a")).toBeUndefined();
    expect(cache.set("d", "way too big")).toBeFalse();
    cache[Symbol.dispose]();
    expect(cache.stats().bytes).toBe(0);
  });

  test("exact buffer ownership, structured values, errors and causes survive IPC", () => {
    expect(encodeIpcPayload("x".repeat(32768)).transfer).toHaveLength(0);
    const buffer = new ArrayBuffer(32769);
    const frame = encodeIpcPayload(buffer);
    expect(frame.transfer[0]).toBe(buffer);
    const received = structuredClone(frame, { transfer: frame.transfer });
    expect(buffer.byteLength).toBe(0);
    expect(decodeIpcPayload<ArrayBuffer>(received).byteLength).toBe(32769);
    const value = { source: "雪".repeat(33000), seed: 8n };
    const encoded = encodeIpcPayload(value);
    expect(encoded.transfer).toHaveLength(1);
    expect(decodeIpcPayload(encoded)).toEqual(value);
    const cause = { code: "INPUT", message: { at: 4 } };
    const error = deserializeStructuredError(serializeStructuredError(new Error("Denied", { cause })));
    expect(error.cause).toMatchObject({ code: "INPUT", message: '{"at":4}' });
    expect(JSON.stringify(serializeStructuredError(cause))).not.toContain("[object Object]");
    const detail = { code: 42n, toJSON() { throw new Error("unsafe serialization"); } };
    Object.assign(detail, { cycle: detail });
    expect(serializeStructuredError(detail).fields).toMatchObject({ code: "42", cycle: "[circular]" });
  });

  test("timers and disposable handles release exactly once", async () => {
    const timers = new TrackedTimerRegistry();
    let calls = 0;
    const tick = () => { calls++; };
    const handle = new DisposableHandle(1, tick);
    const other = new AsyncDisposableHandle(1, tick);
    handle[Symbol.dispose]();
    handle[Symbol.dispose]();
    await Promise.all([other[Symbol.asyncDispose](), other[Symbol.asyncDispose]()]);
    timers.cancel(timers.scheduleTimeout(tick, 5));
    timers.scheduleInterval(tick, 2);
    timers[Symbol.dispose]();
    await Bun.sleep(10);
    expect(calls).toBe(2);
    expect(timers.size).toBe(0);
  });
});

describe("warm isolates", () => {
  test("retires after 64 jobs, lower job or byte watermarks and idle expiry", async () => {
    await using pool = new TerminalWorkerPool({ maxWorkers: 1 });
    for (let n = 0; n < 64; n++) {
      expect(await pool.run(terminal, { n })).toMatchObject({ main: false, value: n * n });
      expect(pool.stats().terminated).toBe(n === 63 ? 1 : 0);
    }
    expect(pool.stats().spawned).toBe(1);
    await using smaller = new TerminalWorkerPool({ maxJobs: 2, maxProcessedBytes: 32768, idleTtlMs: 30 });
    await smaller.run(terminal, { n: 0 });
    await smaller.run(terminal, { n: 1 });
    expect(smaller.stats().terminated).toBe(1);
    await smaller.run(checksum, new Uint8Array(65536));
    expect(smaller.stats().terminated).toBe(2);
    await smaller.run(terminal, { n: 42 });
    await Bun.sleep(55);
    expect(smaller.stats().terminated).toBe(3);
  });

  test("recycles failed, timed-out and aborted isolates and rejects requests on shutdown", async () => {
    await using pool = new TerminalWorkerPool({ maxWorkers: 1 });
    await expect(pool.run(terminal, { n: -1 })).rejects.toMatchObject({ code: "FAULT" });
    await pool.ready();
    await expect(pool.run(terminal, { n: -2 }, { timeoutMs: 15 })).rejects.toMatchObject({ name: "TimeoutError" });
    await pool.ready();
    const controller = new AbortController();
    const pending = pool.run(terminal, { n: -2 }, { signal: controller.signal });
    await Bun.sleep(5);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(pool.stats().terminated).toBe(3);
    await using lease = await pool.lease();
    const queued = pool.run(terminal, { n: 3 });
    expect(pool.stats().queued).toBe(1);
    await pool.close();
    await expect(queued).rejects.toThrow();
    expect(pool.stats().workers).toBe(0);
  });

  test("passive actor reads stay cold, same-key runs share a worker, only idle LRU is reclaimed", async () => {
    const states: string[] = [];
    await using actors = new ActorWorkerPool({ ...actorLimits, onState: (key, state) => states.push(key + ":" + state) });
    expect(actors.peek("a")).toBeUndefined();
    expect(actors.stats().spawned).toBe(0);
    const [first, second] = await Promise.all([actors.lease("a"), actors.lease("a")]);
    expect(actors.peek("a")?.activeRuns).toBe(2);
    await first[Symbol.asyncDispose]();
    expect(actors.stats().spawned).toBe(1);
    { await using b = await actors.lease("b"); }
    { await using c = await actors.lease("c"); }
    expect(actors.peek("b")).toBeUndefined();
    expect(actors.peek("a")?.state).toBe("active");
    await second[Symbol.asyncDispose]();
    { await using d = await actors.lease("d"); }
    expect(actors.peek("c")).toBeUndefined();
    await actors.close();
    expect(actors.stats().forcedTerminations).toBe(0);
    expect(states.filter(s => s.startsWith("a:"))).toEqual(
      ["a:spawning", "a:ready", "a:active", "a:ready", "a:draining", "a:terminated"]);
  });

  test("RSS pressure retires actors only after the last active lease releases", async () => {
    await using actors = new ActorWorkerPool({ ...actorLimits, maxActors: 1, maxRssMiB: 1 });
    const a = await actors.lease("a");
    expect(actors.peek("a")!.rssMiB).toBeGreaterThan(1);
    await expect(actors.lease("b")).rejects.toThrow("busy");
    expect(actors.peek("a")?.state).toBe("active");
    await a[Symbol.asyncDispose]();
    expect(actors.peek("a")).toBeUndefined();
    expect(actors.stats()).toMatchObject({ terminated: 1, forcedTerminations: 0 });
  });

  test("actor guards consume bytecode fuel and reset between calls", async () => {
    await using actors = new ActorWorkerPool(actorLimits);
    await using lease = await actors.lease("one");
    expect(await Promise.all([lease.value.guard(guard), lease.value.guard(guard)])).toEqual([expected, expected]);
    expect(await lease.value.guard({ ...guard, fuel: 100, source: "for (;;) {}" }).catch(e => e)).toMatchObject({
      name: "BlueprintBudgetFault", limitKind: "cpu_fuel", rollbackConfirmed: true,
    });
    expect(await lease.value.guard({ ...guard, source: "new ArrayBuffer(9 * 1048576)" }).catch(e => e))
      .toMatchObject({ limitKind: "wasm_memory" });
    expect(await lease.value.guard(guard)).toEqual(expected);
  });

  test("prewarmed 32 MiB hermetic workers reset state and terminate on any guard fault", async () => {
    await using pool = new BlueprintWorkerPool();
    await pool.ready();
    expect(await pool.execute(guard)).toEqual(expected);
    expect(await pool.execute(guard)).toEqual(expected);
    expect(await pool.execute({ ...guard, source: "new ArrayBuffer(12 * 1048576).byteLength" })).toBe(12 * 1048576);
    expect(await pool.execute({ ...guard, source: "new ArrayBuffer(33 * 1048576)" }).catch(e => e))
      .toMatchObject({ name: "BlueprintBudgetFault", limitKind: "wasm_memory" });
    expect(await pool.execute({ ...guard, source: "while (true) {}", fuel: 100 }).catch(e => e))
      .toMatchObject({ limitKind: "cpu_fuel" });
    expect(await pool.execute({ ...guard, source: "for (;;) {}", timeoutMs: 0.01 }).catch(e => e))
      .toMatchObject({ limitKind: "timeout" });
    expect(await pool.execute({ ...guard, source: "fetch('https://invalid.invalid')" }).catch(e => e)).toBeInstanceOf(Error);
    expect(pool.stats().terminated).toBe(4);
  });
});

test("seeded kernel draws, gravity and dice notation", () => {
  const seed = deriveDeterministicSeed("a", 1, "b");
  expect(seed).toBe(1772556226727685375n);
  expect(deriveDeterministicSeed("a", 1, "b", 1)).not.toBe(seed);
  const a = new Xoshiro128StarStar(seed), b = new Xoshiro128StarStar("a", 1, "b", 0);
  const fixed = new Xoshiro128StarStar(1n);
  expect(Array.from({ length: 5 }, () => fixed.nextUint32())).toEqual([1695105466, 1423115009, 634581793, 1068227753, 716759206]);
  for (const notation of ["d6", "2d6", "3d8+4", "2d10-3"]) {
    expect(rollDiceNotation(a, notation)).toBe(rollDiceNotation(b, notation));
  }
  expect(rollDiceNotation(a, "3d1-5")).toBe(-2);
  expect(() => rollDiceNotation(a, "d0")).toThrow();
  expect(pickFrom(b, ["only"])).toBe("only");
  const u = a.nextFloat();
  expect(u).toBeGreaterThan(0);
  expect(u).toBeLessThan(1);
  expect(applySovereigntyGravity(u, 0.5)).toBe(u);
  expect(applySovereigntyGravity(u, 0)).toBeLessThan(u);
  expect(applySovereigntyGravity(u, 1)).toBeGreaterThan(u);
});

test("Pi contracts are closed and preserve the canonical role, error and situation vocabularies", () => {
  const v = kernelValidators;
  expect(v.keysetPageAsk.check({ limit: 200 })).toBeTrue();
  expect(v.keysetPageAsk.check({ limit: 201 })).toBeFalse();
  expect(v.keysetPageReply(int()).check({ items: [1], realityId: "r1", nextCursor: null, asOfStateSeq: 9, asOfTurnSeq: 9 })).toBeTrue();
  expect(v.sovereigntyProfile.check({ master: 1.1 })).toBeFalse();
  expect(v.physicalParentEdge.check({ mode: "inside", parentEntityId: "bag", placeId: "room" })).toBeFalse();
  expect(v.seatRole.check("Principal Character")).toBeTrue();
  expect(v.turnSituation.check("no-premise")).toBeTrue();
  expect(v.turnSituation.check("no_premise")).toBeFalse();
  const fault: ApiErrorCode = "seat_fault";
  expect(v.apiErrorEnvelope.check(makeApiError(fault, "Seat stopped", { seatId: "one", retryable: true }))).toBeTrue();
});

test("PostgreSQL 17 template, complete DDL, vector degradation and isolated clones", async () => {
  await using a = await openV5TestDb();
  await using b = await openV5TestDb();
  expect(a.pgVersion).toStartWith("17.12");
  const sql = a.sql;
  if (process.env.RPE_TEST_DATABASE_URL) {
    const [config] = await sql`SHOW max_connections`;
    expect(Number(config.max_connections)).toBeGreaterThanOrEqual(250);
    const [template] = await sql`SELECT numbackends FROM pg_stat_database WHERE datname='rpe_v5_template'`;
    expect(template.numbackends).toBe(0);
  }
  const probe = await probePgVector(sql);
  expect(await ensureRpeV5Schema(sql)).toEqual(probe);
  const tables = await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'rpe_v5' ORDER BY 1 LIMIT ${RPE_V5_CORE_TABLES.length + 1}`;
  expect(tables.map(t => t.tablename)).toEqual([...RPE_V5_CORE_TABLES].sort());
  expect(tables).toHaveLength(RPE_V5_CORE_TABLES.length);
  const expectedIndexes = [
    "rpe_auth_session_token_sha256_key", "rpe_beat_world_turn_idx", "rpe_belief_derived_gin",
    "rpe_belief_episodes_gin", "rpe_belief_lookup_idx", "rpe_bp_edge_state_idx",
    "rpe_bp_head_owner_idx", "rpe_bp_head_parent_idx", "rpe_bp_head_place_idx",
    "rpe_bp_head_sched_idx", "rpe_bp_head_state_idx", "rpe_bp_head_tags_gin",
    "rpe_bp_head_target_idx", "rpe_bp_head_text_idx", "rpe_bp_head_unique_key_idx",
    "rpe_bp_ref_target_idx", "rpe_bp_rev_cut_idx", "rpe_bp_rev_state_idx",
    "rpe_branch_tree_idx", "rpe_custody_item_idx", "rpe_entity_receipt_idx",
    "rpe_episode_actor_state_idx", "rpe_episode_receipts_gin", "rpe_episode_source_ep_idx",
    "rpe_episode_tsv_gin", "rpe_epoch_branch", "rpe_guidance_lookup_idx",
    "rpe_guidance_search_idx", "rpe_guidance_state_idx", "rpe_head_cast_idx",
    "rpe_head_handle_gin", "rpe_head_name_gin", "rpe_head_parent_idx",
    "rpe_head_ptr_kind_idx", "rpe_head_ptr_place_idx", "rpe_horizon_kind_idx",
    "rpe_ingestion_active_idx", "rpe_ingestion_category", "rpe_ingestion_clean",
    "rpe_ingestion_exceptions", "rpe_ingestion_jobs", "rpe_ingestion_kind",
    "rpe_ingestion_life", "rpe_ingestion_order", "rpe_ingestion_pair",
    "rpe_ingestion_person", "rpe_ingestion_scene", "rpe_mcp_grant_token_sha256_key",
    "rpe_media_turn_picture_idx", "rpe_mind_revision_idx", "rpe_portal_from_idx",
    "rpe_portal_to_idx", "rpe_proposal_queue_idx", "rpe_receipt_branch_op_idx",
    "rpe_receipt_branch_reality_state_idx", "rpe_receipt_branch_state_idx", "rpe_receipt_entities_gin",
    "rpe_rel_from_idx", "rpe_rel_to_idx", "rpe_search_branch_state_idx",
    "rpe_search_entities_gin", "rpe_search_trgm_gin", "rpe_search_tsv_en_gin",
    "rpe_search_tsv_simple_gin", "rpe_seat_grant_token_sha256_key", "rpe_sensory_inbox_pending_idx",
    "rpe_sensory_receipt_idx", "rpe_session_active_idx", "rpe_session_grant_idx",
    "rpe_snapshot_cut_idx", "rpe_staged_adj_open_idx", "rpe_take_world_turn_idx",
    "rpe_unknown_cut_idx", "rpe_wiki_backlink_to_idx", "rpe_wiki_entity_idx",
    "rpe_wiki_handle_idx", "rpe_world_list_idx",
    ...RPE_V5_CORE_TABLES.map(name => name + "_pkey"),
  ];
  const indexes = await sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'rpe_v5' ORDER BY 1 LIMIT ${expectedIndexes.length + 1}`;
  expect(indexes.map(row => row.indexname)).toEqual(expectedIndexes.sort());
  await sql`INSERT INTO rpe_v5.rpe_world (world_id,title,forged_sovereignty,default_sovereignty,created_at,updated_at)
    VALUES ('w','Test','{}','{}',1,2)`;
  await using supervisor = new KernelSupervisor();
  const deadlineAtMs = Date.now() + 2500;
  expect(await supervisor.dispatch(actorTitle, { connectionUrl: a.connectionUrl, worldId: "w" },
    { actorKey: "lobby", deadlineAtMs })).toEqual({
    actor: "lobby", read: { title: "Test", plane: "worker-terminal", deadline: deadlineAtMs },
  });
  expect(await b.sql`SELECT 1 FROM rpe_v5.rpe_world WHERE world_id = 'w'`).toHaveLength(0);
  await expect(ensureHalfvecPartitionTable(sql, "bad;name", 8)).rejects.toThrow();
  await expect(ensureHalfvecPartitionTable(sql, "model", 4001)).rejects.toThrow();
  expect(await ensureHalfvecPartitionTable(sql, "model", 3072)).toBe(probe.halfvecSupported ? "rpe_search_vec_model_3072" : null);
  if (probe.halfvecSupported) {
    const [index] = await sql`SELECT indexdef FROM pg_indexes WHERE schemaname = 'rpe_v5' AND indexname = 'rpe_search_vec_model_3072_hnsw'`;
    expect(index.indexdef).toContain("halfvec_cosine_ops");
  }
  // Even on a host with pgvector installed, exercise the denied-install savepoint in an isolated clone.
  await b.sql.begin(async tx => {
    await tx`DROP EXTENSION IF EXISTS vector`;
    await tx`SET LOCAL ROLE pg_read_all_data`;
    expect((await probePgVector(tx)).halfvecSupported).toBeFalse();
    expect(await ensureHalfvecPartitionTable(tx, "model", 3072)).toBeNull();
    expect(await tx`SELECT 1 AS alive`).toHaveLength(1);
  });
}, testLimitMs);
