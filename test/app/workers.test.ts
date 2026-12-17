// A worker thread with nothing to do ends after the pool's idle time and lets its memory go; the next task starts another, and the
// index file's writer opens the file again on its new thread.

import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appRoutes, lineLog, STATUS_PATH } from "../../src/app";
import { Answers } from "../../src/app/answers";
import { Builds } from "../../src/app/update";
import { IndexFile } from "../../src/app/index-file/index-file";
import { Workers, TaskTimedOut, WorkersBusy, WorkersClosed } from "../../src/app/workers/pool";
import { checked, checkBytes, pack, type ReadBrief, readLimits, ReadRefused, unpack } from "../../src/app/workers/reads";
import { grepLines } from "../../src/app/workers/grep";

const log = lineLog(() => undefined);
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** Waits for a thread to end: real threads end in real time, which no fake clock moves, so the condition is looked at until it holds. */
async function until(what: string, check: () => boolean): Promise<void> {
  const end = Date.now() + 4_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await Bun.sleep(5);
  }
}

test("sibling reads share immutable work and cancelling one waiter leaves the other alive", async () => {
  const workers = new Workers({ threads: 1, siblings: 2, decodedBytes: 128, readBytes: 128, name: "readers", log });
  closing.push(() => workers.close());
  const first = new AbortController(), second = new AbortController();
  const result = Promise.withResolvers<string>();
  const starts: AbortSignal[] = [];
  const read = (s: AbortSignal) => workers.shared("same owner and revision", s, async active => {
    starts.push(active);
    return result.promise;
  });
  const cancelled = read(first.signal).catch(error => error);
  const retained = read(second.signal);
  first.abort();
  expect(await cancelled).toBe(first.signal.reason);
  expect(starts).toHaveLength(1);
  expect(starts[0]!.aborted).toBe(false);
  result.resolve("present");
  expect(await retained).toBe("present");
});

test("a thread with no task ends after the idle time, and the next task starts another; the index file's writer writes on after its thread ended", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rpe-workers-"));
  closing.push(async () => rmSync(dir, { recursive: true, force: true }));
  const workers = new Workers({ threads: 2, name: "the idle test's pool", log, idleMs: 20 });
  closing.push(() => workers.close());
  const index = await IndexFile.open({ path: join(dir, "index.db"), workers, batch: 50, busyMs: 5000, log });
  closing.push(() => index.close());

  expect(await workers.run("parseJson", new TextEncoder().encode('{"a":1}'))).toEqual({ a: 1 });
  expect(workers.running).toBe(1);
  await until("the pool's thread to end", () => workers.running === 0);
  expect(await workers.run("parseJson", new TextEncoder().encode('{"b":2}'))).toEqual({ b: 2 });

  await index.put("messages", "user-ann", [{ id: "m1", revision: "r1", scope: "chat-a", text: "the lamp turns" }]);
  await until("the writer's thread to end", () => index.threads === 0);
  const other = new Database(join(dir, "index.db"));
  try {
    other.run("BEGIN IMMEDIATE");
    const writing = index.put("messages", "user-ann", [{ id: "m2", revision: "r1", scope: "chat-a", text: "the lamp is lit" }]);
    // A reopened writer must still wait for the other connection. Release it on the main thread.
    const release = setTimeout(() => other.run("COMMIT"), 250);
    try {
      expect(await writing).toEqual({ written: 1 });
    } finally {
      clearTimeout(release);
    }
  } finally {
    other.close();
  }
  expect((await index.search("messages", "user-ann", "lamp", { limit: 10 })).map((hit) => hit.id).sort()).toEqual(["m1", "m2"]);
});

test("grepLines stops a backtracking single-line regex at its deadline via RPH's runPattern even without a pool", () => {
  const started = performance.now();
  const result = grepLines({ text: `${"a".repeat(60)}\n`, source: "(a+)+b", flags: "", lineChars: 1000, most: 10, until: started + 60 });
  expect(performance.now() - started).toBeLessThan(1_500);
  expect(result).toEqual({ hits: [], late: true });
});

test("grepLines runs directly on a pool worker thread without nested runPattern round-trips and still times out on backtracking regexes", async () => {
  const workers = new Workers({ threads: 1, name: "grep-worker-test", log, idleMs: 5_000 });
  closing.push(() => workers.close());
  // Warm the single worker thread first so thread startup is not part of the grep timing.
  expect(await workers.run("parseJson", new TextEncoder().encode("1"))).toBe(1);

  const lines = Array.from({ length: 5_000 }, (_, i) => (i === 4_999 ? "harbor lantern signal" : `quiet line ${i} along the pier`)).join("\n");
  const began = performance.now();
  const found = await workers.run("grepLines", { text: lines, source: "lantern", flags: "", lineChars: 200, most: 10 }, [], { timeoutMs: 2_000 });
  const elapsed = performance.now() - began;
  expect(found).toEqual({ hits: [{ line: 5_000, text: "harbor lantern signal", cut: false }], late: false });
  // Direct regex matching on 5,000 lines takes a few ms; nested per-line Atomics.wait workers took multiple seconds.
  expect(elapsed).toBeLessThan(500);

  // A backtracking regex on the pool worker is terminated by the pool's timeout and replaced cleanly.
  const stuckBegan = performance.now();
  await expect(
    workers.run("grepLines", { text: `${"a".repeat(60)}\n`, source: "(a+)+b", flags: "", lineChars: 1000, most: 10 }, [], { timeoutMs: 80 }),
  ).rejects.toBeInstanceOf(TaskTimedOut);
  expect(performance.now() - stuckBegan).toBeLessThan(1_000);
  expect(await workers.run("parseJson", new TextEncoder().encode('{"recovered":true}'))).toEqual({ recovered: true });
});

test("WorkerPool starts timeoutMs at enqueue so queued jobs time out promptly without killing an unrelated busy worker", async () => {
  const workers = new Workers({ threads: 1, name: "queue-timeout-test", log, idleMs: 5_000 });
  closing.push(() => workers.close());
  // Warm the single worker so job #1 occupies it immediately.
  expect(await workers.run("parseJson", new TextEncoder().encode("0"))).toBe(0);

  const began = performance.now();
  let busyFinishedAt = 0;
  let queuedFailedAt = 0;

  // Job #1 occupies the only thread for ~400 ms before its own timeout fires.
  const busy = workers
    .run("grepLines", { text: `${"a".repeat(60)}\n`, source: "(a+)+b", flags: "", lineChars: 1000, most: 10 }, [], { timeoutMs: 400 })
    .catch((err) => {
      busyFinishedAt = performance.now() - began;
      return err;
    });

  // Job #2 sits in #queue behind job #1 with a 60 ms deadline — must reject promptly while job #1 is still running!
  const queued = workers
    .run("parseJson", new TextEncoder().encode('{"queued":true}'), [], { timeoutMs: 60 })
    .catch((err) => {
      queuedFailedAt = performance.now() - began;
      return err;
    });

  // Job #3 waits behind job #1 with no short timeout and completes once the pool replaces the timed-out worker.
  const after = workers.run("parseJson", new TextEncoder().encode('{"after":true}'));

  const [queuedErr, busyErr, afterOut] = await Promise.all([queued, busy, after]);
  expect(queuedErr).toBeInstanceOf(TaskTimedOut);
  expect(busyErr).toBeInstanceOf(TaskTimedOut);
  expect(queuedFailedAt).toBeLessThan(250);
  expect(busyFinishedAt).toBeGreaterThanOrEqual(350);
  expect(afterOut).toEqual({ after: true });
});

test("bounded workers refuse overload and cancel queued and running reads without starving control work", async () => {
  const workers = new Workers({ threads: 1, backlog: 1, name: "bounded", log });
  closing.push(() => workers.close());
  const running = new AbortController();
  const waiting = new AbortController();
  const bytes = new TextEncoder().encode("2");
  const busy = workers.run("grepLines", { text: "a".repeat(60), source: "(a+)+b", flags: "", lineChars: 1000, most: 10 },
    [], { signal: running.signal }).catch((error: unknown) => error);
  const queued = workers.run("parseJson", bytes, [], { signal: waiting.signal }).catch((error: unknown) => error);
  expect(() => workers.admitRead("reader")).toThrow(WorkersBusy);
  await expect(workers.run("parseJson", bytes)).rejects.toBeInstanceOf(WorkersBusy);
  const status = appRoutes("1.0.0", 0, null, new Builds({ version: "1.0.0", file: null, log }), new Answers(60_000))
    .find((route) => route.path === STATUS_PATH)!;

  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(workers.pending).toBe(2);
  const handle = status.handle as (call: Record<string, unknown>) => unknown;
  expect(await handle({})).toEqual({ name: "rpe", version: "1.0.0", lumiverse: null });
  waiting.abort();
  expect(await queued).toBe(waiting.signal.reason);
  const next = workers.run("parseJson", bytes);
  running.abort();
  expect(await busy).toBe(running.signal.reason);
  expect(await next).toBe(2);
  expect(workers.pending).toBe(0);
  await workers.close();
  await expect(workers.run("parseJson", bytes)).rejects.toBeInstanceOf(WorkersClosed);
});

test("one clone budget covers map keys, wording, fields, answers and a second pass", () => {
  const limits = { ...readLimits(), readBytes: 2048 };
  const brief: ReadBrief = { path: "", mark: "", limits, settings: {}, remaining: limits.readBytes };
  const fields = new Map([["key", { field: "x".repeat(360) }]]);
  const input = { brief, args: { at: "x".repeat(390) }, fields };
  const sent = pack(brief, input);
  fields.clear();
  const worker = unpack(sent);
  expect(worker.fields.size).toBe(1);
  expect(worker.brief.remaining).toBe(brief.remaining);
  const reply = { fields: worker.fields, parts: ["y".repeat(300)] };
  const packet = pack(worker.brief, reply);
  expect(checked(brief, { ok: true, packet })).toEqual(reply);
  expect(brief.remaining).toBe(worker.brief.remaining);
  expect(brief.remaining).toBe(limits.readBytes - sent.bytes.byteLength - packet.bytes.byteLength);
  expect(() => pack(brief, input)).toThrow(ReadRefused);
  expect(() => checkBytes(new Map([["x".repeat(2048), 0]]), limits)).toThrow(ReadRefused);
  expect(() => checkBytes(new Map([["x", "📘".repeat(520)]]), limits)).toThrow(ReadRefused);
  // Even when the preflight fits, structural overhead can put the actual encoded data over budget.
  expect(() => pack({ ...brief, remaining: 100 }, Array(60).fill(42))).toThrow(ReadRefused);
});
