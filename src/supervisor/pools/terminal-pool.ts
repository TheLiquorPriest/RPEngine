// CORE §1.3. Bounded, exclusive Bun worker leases. No failed isolate returns to the idle list.
import {
  AsyncDisposableHandle, Deadline, TrackedTimerRegistry, decodeIpcPayload, deserializeStructuredError,
  assertDownwardPlaneCall, localPlane, workerEntryUrl,
  encodeIpcPayload, serializeStructuredError, timeoutError, type RunOptions, type IpcPayload, type StructuredError,
} from "../ipc";
import type { WorkerOperation } from "../planes";

export interface TerminalPoolOptions {
  maxWorkers?: number;
  maxJobs?: number;
  maxProcessedBytes?: number;
  maxRssDeltaMiB?: number;
  idleTtlMs?: number;
  workerUrl?: URL;
  onResources?: (plane: LeafPlane, snapshot: PoolStats) => void;
}

export interface WorkerRequest {
  op: WorkerOperation;
  input: IpcPayload;
  deadlineAtMs: number;
}

interface WorkerReply {
  ready?: boolean;
  output?: IpcPayload;
  error?: StructuredError;
  heapMiB: number;
}

type Slot = {
  id: number;
  worker: Worker;
  ready: PromiseWithResolvers<void>;
  started: boolean;
  leased: boolean;
  used: boolean;
  idle?: ReturnType<typeof setTimeout>;
  pending?: PromiseWithResolvers<IpcPayload>;
  jobsRun: number;
  processedBytes: number;
  initialRss: number;
  heapMiB: number;
};

export type LeafPlane = "worker-terminal" | "worker-blueprint";

export type PoolStats = ReturnType<IsolatePool["stats"]>;

export class IsolatePool implements AsyncDisposable {
  private readonly slots = new Set<Slot>();
  private readonly timers = new TrackedTimerRegistry();
  private readonly waiters = new Set<() => void>();
  private readonly shutdown = new AbortController();
  private readonly jobs = new Map<string, { name: string; startMs: number; cancel: AbortController }>();
  private spawned = 0;
  private terminated = 0;
  private completed = 0;
  private readonly limits: Required<Omit<TerminalPoolOptions, "onResources">>;
  private readonly publish: () => void;

  constructor(readonly plane: LeafPlane, url: URL, options: TerminalPoolOptions) {
    assertDownwardPlaneCall(localPlane(), plane);
    this.limits = {
      workerUrl: options.workerUrl ?? url,
      maxWorkers: options.maxWorkers ?? 2,
      maxJobs: Math.min(options.maxJobs ?? 64, 64),
      maxProcessedBytes: Math.min(options.maxProcessedBytes ?? 128 * 1024 * 1024, 128 * 1024 * 1024),
      maxRssDeltaMiB: Math.min(options.maxRssDeltaMiB ?? 96, 96),
      idleTtlMs: Math.min(options.idleTtlMs ?? 15_000, 15_000),
    };
    const { maxWorkers, maxJobs, maxProcessedBytes, maxRssDeltaMiB, idleTtlMs } = this.limits;
    if (![maxWorkers, maxJobs, maxProcessedBytes, idleTtlMs].every(v => Number.isSafeInteger(v) && v > 0)
      || !(maxRssDeltaMiB >= 0)) throw new RangeError("Invalid worker limits");
    this.publish = () => options.onResources?.(plane, this.stats());
    this.spawn();
  }

  private spawn(): Slot {
    const worker = new Worker(this.limits.workerUrl, { name: this.plane, smol: true });
    const slot: Slot = {
      worker, id: ++this.spawned, ready: Promise.withResolvers<void>(), started: false, leased: false,
      jobsRun: 0, processedBytes: 0, initialRss: process.memoryUsage.rss(), heapMiB: 0, used: false,
    };
    this.slots.add(slot);
    // A prewarm failure can precede the first lease. A waiter still observes the original rejection.
    void slot.ready.promise.catch(() => this.wake());
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (!this.slots.has(slot)) return;
      slot.heapMiB = data.heapMiB;
      if (data.error) this.retire(slot, deserializeStructuredError(data.error));
      else if (data.ready && !slot.started) {
        slot.started = true;
        slot.initialRss = process.memoryUsage.rss();
        slot.ready.resolve();
        if (!slot.leased) this.idle(slot);
        this.publish();
      } else if (slot.pending && data.output) slot.pending.resolve(data.output);
      else this.retire(slot, new Error("Unexpected worker reply"));
    };
    worker.onerror = event => {
      event.preventDefault();
      this.retire(slot, event.error ?? new Error(event.message));
    };
    worker.onmessageerror = () => this.retire(slot, new Error("Invalid worker frame"));
    worker.addEventListener("close", () => this.retire(slot, new Error("Worker exited")));
    return slot;
  }

  private wake() {
    const next = this.waiters.values().next().value;
    if (next && this.waiters.delete(next)) next();
  }

  private expired(slot: Slot) {
    return slot.jobsRun >= this.limits.maxJobs || slot.processedBytes >= this.limits.maxProcessedBytes
      || (process.memoryUsage.rss() - slot.initialRss) / 1048576 > this.limits.maxRssDeltaMiB;
  }

  private retire(slot: Slot, reason: unknown = new Error("Worker recycled")) {
    if (!this.slots.delete(slot)) return;
    if (slot.idle) this.timers.cancel(slot.idle);
    slot.worker.terminate();
    this.terminated++;
    slot.ready.reject(reason);
    slot.pending?.reject(reason);
    this.publish();
    this.wake();
  }

  private idle(slot: Slot) {
    if (!this.slots.has(slot)) return;
    if (slot.pending || this.expired(slot)) return this.retire(slot);
    slot.leased = false;
    slot.idle = this.timers.scheduleTimeout(() => this.retire(slot), this.limits.idleTtlMs);
    this.wake();
  }

  async ready() {
    this.shutdown.signal.throwIfAborted();
    const first = this.slots.values().next().value ?? this.spawn();
    await first.ready.promise;
  }

  async lease(options: RunOptions = {}) {
    assertDownwardPlaneCall(localPlane(), this.plane);
    const deadline = new Deadline(options, { signal: this.shutdown.signal });
    let slot: Slot | undefined;
    try {
      for (;;) {
        deadline.signal.throwIfAborted();
        slot = [...this.slots].find(s => !s.leased);
        if (!slot && this.slots.size < this.limits.maxWorkers) slot = this.spawn();
        if (slot) break;
        const waiting = Promise.withResolvers<void>();
        this.waiters.add(waiting.resolve);
        try {
          await deadline.wait(waiting.promise);
        } finally {
          this.waiters.delete(waiting.resolve);
        }
      }
      const current = slot;
      current.leased = true;
      current.used = false;
      if (current.idle) this.timers.cancel(current.idle);
      await deadline.wait(current.ready.promise);
      let released = false;
      const abort = () => this.retire(current, deadline.signal.reason);
      deadline.signal.addEventListener("abort", abort, { once: true });
      const run = async (op: WorkerOperation, input: unknown) => {
        deadline.signal.throwIfAborted();
        if (released || current.used || !this.slots.has(current)) throw new Error("Inactive worker lease");
        current.used = true;
        try {
          const body = encodeIpcPayload(input);
          const pending = Promise.withResolvers<IpcPayload>();
          current.worker.postMessage({
            op: { name: op.name, moduleUrl: op.moduleUrl }, input: body, deadlineAtMs: deadline.deadlineAtMs,
          }, body.transfer);
          current.pending = pending;
          const reply = await deadline.wait(pending.promise);
          current.pending = undefined;
          current.jobsRun++;
          current.processedBytes += body.byteLength + reply.byteLength;
          this.completed++;
          if (this.expired(current)) this.retire(current);
          return decodeIpcPayload(reply);
        } catch (error) {
          this.retire(current, error);
          throw error;
        }
      };
      return new AsyncDisposableHandle({ workerId: current.id, run }, () => {
        released = true;
        deadline.signal.removeEventListener("abort", abort);
        deadline[Symbol.dispose]();
        this.idle(current);
      });
    } catch (error) {
      if (slot) this.retire(slot, error);
      deadline[Symbol.dispose]();
      throw error;
    }
  }

  async run(op: WorkerOperation & { timeoutMs?: number }, input: unknown, options: RunOptions = {}) {
    const id = crypto.randomUUID();
    const cancel = new AbortController();
    this.jobs.set(id, { name: op.name, startMs: Date.now(), cancel });
    try {
      const signal = options.signal ? AbortSignal.any([options.signal, cancel.signal]) : cancel.signal;
      const timeoutMs = Math.min(options.timeoutMs ?? Infinity, op.timeoutMs ?? Infinity);
      const admitted = this.lease({ ...options, timeoutMs, signal });
      this.publish();
      await using lease = await admitted;
      this.publish();
      return await lease.value.run(op, input);
    } finally {
      this.jobs.delete(id);
      this.publish();
    }
  }

  cancel(id: string) {
    const job = this.jobs.get(id);
    job?.cancel.abort();
    return !!job;
  }

  stats() {
    return {
      spawned: this.spawned, terminated: this.terminated, completed: this.completed,
      maxWorkers: this.limits.maxWorkers, workers: this.slots.size, queued: this.waiters.size,
      leases: [...this.slots].map(s => ({
        id: s.id, active: s.leased, jobsRun: s.jobsRun, processedBytes: s.processedBytes, heapMiB: s.heapMiB,
      })),
      tasks: Array.from(this.jobs, ([id, { name, startMs }]) => ({ id, name, startMs })),
    };
  }

  async close() {
    this.shutdown.abort();
    for (const slot of this.slots) this.retire(slot, this.shutdown.signal.reason);
    this.timers[Symbol.dispose]();
  }

  [Symbol.asyncDispose]() { return this.close(); }
}

export class TerminalWorkerPool extends IsolatePool {
  constructor(options: TerminalPoolOptions = {}) {
    super("worker-terminal", workerEntryUrl("terminal"), options);
  }
}

export function serveIsolate(run: (op: WorkerOperation, input: unknown, deadlineAtMs: number) => Promise<unknown>) {
  const heap = () => process.memoryUsage().heapUsed / 1048576;
  self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
    try {
      if (Date.now() >= data.deadlineAtMs) throw timeoutError();
      const output = encodeIpcPayload(await run(data.op, decodeIpcPayload(data.input), data.deadlineAtMs));
      postMessage({ output, heapMiB: heap() }, output.transfer);
    } catch (error) {
      postMessage({ error: serializeStructuredError(error), heapMiB: heap() });
    }
  };
  postMessage({ ready: true, heapMiB: heap() });
}
