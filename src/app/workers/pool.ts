// Heavy work off the main thread (plan §4.1): worker threads, so a long prompt's parse or a search over a
// long chat never stalls another chat's turn, the extension's question or a page.
//
// Every thread runs from the app's own file, the file this module was loaded from: in the built app that
// is the one bundle a server runs (an update or a swap that moves the file moves its threads with it,
// R-13); run from source, it is this module. Loaded on a thread RPE started, the file serves tasks and
// nothing else (`serveTasks`, below; the process's entry imports the application on the main thread alone).
//
// A task is a function of the one list (`tasks.ts`), named and typed there: it is handed its input, and
// its answer, or its failure, goes back to its caller. A failure is in the log too, and the pool goes on;
// a thread that died is let go and its task failed, and the next task starts another. A thread takes one
// task at a time; threads are started as tasks come, up to the pool's number, and stopped with the app.
// Each holds a whole runtime of its own (about 50 MB in the built app), so one left with no task for the
// pool's idle time (`workers.idleSeconds`) ends and lets its memory go; the next task starts another.
//
// What a thread must hold to run a task as the main thread would (the engine's lines of words, `SHARED` in `tasks.ts`) is shared with it:
// `share` tells every thread now running and each one started after, in order before its first task; a thread whose pool shared nothing
// begins its first task with the shipped files' own, so no thread says its words from nothing.

import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, type Transferable, Worker, workerData } from "node:worker_threads";
import type { Log } from "rp-harness/contract";
import { SHARED, SHARED_SHIPPED, type SharedName, type SharedValue, TASKS, type TaskInput, type TaskName, type TaskOutput } from "./tasks";

/** What marks a thread as one of RPE's, in the data it is started with. */
const THREAD_MARK = "rpeWorker";
/** The file every thread runs: the app's own, or this module run from source. */
const THREAD_FILE = fileURLToPath(import.meta.url);

/** The number of threads where the setting names none: the machine's cores less one, at least one. */
export function defaultThreads(): number {
  return Math.max(1, availableParallelism() - 1);
}

/** A task's failure as its thread answered it: the error's name and words, rebuilt for its caller. */
export class TaskFailed extends Error {
  constructor(
    readonly task: string,
    name: string,
    message: string,
  ) {
    super(message);
    this.name = name;
  }
}

/** A task that ran past the time it was given: its thread was ended. */
export class TaskTimedOut extends Error {
  constructor(
    readonly task: string,
    readonly ms: number,
  ) {
    super(`${task} ran past ${ms} ms`);
    this.name = "TaskTimedOut";
  }
}

/** The pool closed before a task could finish. */
export class WorkersClosed extends Error {
  override name = "WorkersClosed";
}

/** The bounded waiting list was full before this task could start. */
export class WorkersBusy extends Error {
  override name = "WorkersBusy";
  readonly retryable = true;
  constructor(readonly task = "read", readonly queueMs = 0, readonly workerMs = 0) {
    super(`${task} could not start after ${queueMs} ms in the queue (${workerMs} ms running). Retry this read.`);
  }
}

/** What a thread answers for one task. */
type Answer = { ok: true; output: unknown } | { ok: false; name: string; message: string };

interface Job {
  estimate: number;
  started?: number;
  task: TaskName;
  input: unknown;
  transfer: readonly Transferable[];
  timeoutMs?: number;
  timer?: Timer;
  release?: () => void;
  dispatched?: (stopped: Promise<void>) => void;
  answered?: () => void;
  thread: Thread | null;
  resolve: (output: unknown) => void;
  reject: (error: unknown) => void;
}

interface Thread {
  worker: Worker;
  job: Job | null;
  /** While it has no task: when it ends, if none comes first. */
  idle?: Timer;
}

export interface WorkersOptions {
  decodedBytes?: number;
  readBytes?: number;
  siblings?: number;
  /** The most threads it runs at once. */
  threads: number;
  /** Waiting reads in addition to running tasks. Defaults to two batches of threads. */
  backlog?: number;
  /** What these threads are, as the log names them. */
  name: string;
  log: Log;
  /** Milliseconds a thread with no task is kept before it ends and lets go of its memory (`workers.idleSeconds`); null or absent: kept until the pool closes. */
  idleMs?: number | null;
}

/** A pool of worker threads that run the tasks of the one list. */
export class Workers {
  readonly #threads: number;
  readonly #name: string;
  readonly #log: Log;
  /** How long a thread with no task is kept; null: until the pool closes. */
  readonly idleMs: number | null;
  readonly #all = new Set<Thread>();
  readonly #idle: Thread[] = [];
  readonly #queue: Job[] = [];
  readonly #shared = new Map<SharedName, unknown>();
  #closed = false;
  readonly #stop = new AbortController();
  readonly #reads = new Map<string, number>();
  #admitted = 0;
  readonly #siblings: number;
  readonly #decodedBytes: number;
  readonly #readBytes: number;
  #decoding = 0;
  #readers = 0;
  readonly #waiting = new Set<() => void>();
  readonly #matching = new Map<string, { controller: AbortController; users: number; result: Promise<unknown> }>();

  // Only a revision-pinned, read-only task may opt in. Every subscriber
  // retains its own deadline and rechecks its own grant before disclosure.
  async shared<T>(key: string, signal: AbortSignal, start: (active: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let held = this.#matching.get(key);
    if (!held) {
      const controller = new AbortController();
      held = { controller, users: 0, result: start(controller.signal) };
      this.#matching.set(key, held);
    }
    held.users++;
    const cancelled = Promise.withResolvers<never>();
    const stop = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    try {
      signal.throwIfAborted();
      return await Promise.race([held.result as Promise<T>, cancelled.promise]);
    } finally {
      signal.removeEventListener("abort", stop);
      if (!--held.users) {
        this.#matching.delete(key);
        held.controller.abort();
      }
    }
  }

  async waitRead(user: string, signal: AbortSignal): Promise<() => void> {
    const start = performance.now();
    for (;;) {
      signal.throwIfAborted();
      try { return this.admitRead(user); } catch (error) {
        if (!(error instanceof WorkersBusy)) throw error;
        if (!this.#backlog || this.#waiting.size >= this.#backlog + this.#siblings)
          throw new WorkersBusy("read", Math.ceil(performance.now() - start));
      }
      await new Promise<void>(resolve => {
        const wake = () => {
          signal.removeEventListener("abort", wake);
          this.#waiting.delete(wake);
          resolve();
        };
        this.#waiting.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
  }

  get closed(): AbortSignal {
    return this.#stop.signal;
  }

  #full(): boolean {
    return !this.#idle.length && this.#all.size + this.#ending.size >= this.#threads &&
      this.#queue.length >= this.#backlog;
  }

  /** Bound preparation too, including time spent awaiting host sources between worker reads. */
  admitRead(user: string): () => void {
    if (this.#closed) throw new WorkersClosed();
    const count = this.#reads.get(user) ?? 0;
    if (this.#full() || count >= this.#threads + Math.ceil(this.#backlog / 2) || this.#admitted >= this.#threads + this.#backlog) throw new WorkersBusy();
    this.#admitted++;
    this.#reads.set(user, count + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#admitted--;
      this.#waiting.values().next().value?.();
      const left = this.#reads.get(user)! - 1;
      if (left) this.#reads.set(user, left);
      else this.#reads.delete(user);
    };
  }

  readonly #backlog: number;
  readonly #ending = new Set<Promise<number>>();

  constructor(options: WorkersOptions) {
    if (!Number.isInteger(options.threads) || options.threads < 1) throw new Error(`A pool runs at least one thread, not ${options.threads}.`);
    this.#threads = options.threads;
    this.#siblings = options.siblings ?? options.threads;
    this.#decodedBytes = options.decodedBytes ?? Infinity;
    this.#readBytes = options.readBytes ?? 1;
    this.#backlog = options.backlog ?? 2 * options.threads;
    if (!Number.isSafeInteger(this.#backlog) || this.#backlog < 0) throw new RangeError("backlog");
    this.#name = options.name;
    this.#log = options.log;
    this.idleMs = options.idleMs ?? null;
  }

  /** How many of its threads are running now, with a task or waiting for one. */
  get running(): number {
    return this.#all.size;
  }

  /**
   * Runs `task` on a thread with `input`, handing over `transfer` (the input's buffers it gives up); its answer, or its failure. With
   * `timeoutMs`, the deadline starts at enqueue: a task still queued past `timeoutMs` is cancelled from the queue without disturbing
   * running threads, and one already running on a thread is stopped by ending its thread; either fails as `TaskTimedOut`.
   */
  run<N extends TaskName>(task: N, input: TaskInput<N>, transfer: readonly Transferable[] = [], options: { timeoutMs?: number; signal?: AbortSignal; dispatched?: (stopped: Promise<void>) => void } = {}): Promise<TaskOutput<N>> {
    if (this.#closed) return Promise.reject(new WorkersClosed(`RPE is stopping, so ${this.#name} ran no ${task}.`));
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    // The separate index writer drains every admitted change, including its close checkpoint.
    // Reserve one extra waiting place for the store's serialized fold.
    const writer = task.startsWith("index") && task !== "indexSearch" && task !== "indexHeld" && task !== "indexRows";
    const reader = !writer && !["parseJson", "fold"].includes(task);
    const estimate = reader ? Math.max(this.#readBytes, (input as { bytes?: SharedArrayBuffer })?.bytes?.byteLength ?? 0) : 0;
    const blocked = reader && this.#readers > 0 && (this.#readers >= this.#siblings || this.#decoding + estimate > this.#decodedBytes);
    // Each sibling may already have one bounded batch of term lookups in
    // progress. Queue that batch without charging a nested preparation slot.
    const fanout = task === "indexSearch" ? Math.max(1, Math.floor(this.#siblings / 2)) : 1;
    const overflow = reader && this.#backlog ? this.#siblings * fanout : 0;
    const reserved = task === "fold" && !this.#queue.some(job => job.task === "fold");
    if (!writer && !reserved && (blocked || this.#full()) && this.#queue.length >= this.#backlog + overflow)
      return Promise.reject(new WorkersBusy(task));
    const done = Promise.withResolvers<TaskOutput<N>>();
    const job: Job = {
      estimate,
      task,
      input,
      transfer,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      thread: null,
      ...(task === "earlierTalk" && options.dispatched && { dispatched: options.dispatched }),
      resolve: done.resolve as (output: unknown) => void,
      reject: done.reject,
    };
    if (!writer && signal) {
      const cancel = () => this.#cancel(job, signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      job.release = () => signal.removeEventListener("abort", cancel);
    }
    if (job.timeoutMs !== undefined) job.timer = setTimeout(() => this.#cancel(job, new TaskTimedOut(job.task, job.timeoutMs!)), job.timeoutMs);
    this.#queue.push(job);
    this.#next();
    return done.promise;
  }

  /** Tells every thread, those running now and each started after, what it needs to run a task as the main thread would (`SHARED`): the last value given for `name` is the one a thread holds. */
  share<N extends SharedName>(name: N, value: SharedValue<N>): void {
    this.#shared.set(name, value);
    for (const thread of this.#all) thread.worker.postMessage({ share: name, value });
  }

  /** Count queued and executing tasks, excluding idle threads. */
  get pending(): number {
    return this.#queue.length + this.#all.size - this.#idle.length;
  }

  /** Stops every thread; a task under way or waiting fails. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#stop.abort(new WorkersClosed());
    for (const wake of this.#waiting) wake();
    for (const job of this.#queue.splice(0)) {
      this.#release(job);
      job.reject(new WorkersClosed(`RPE is stopping, so ${this.#name} ran no ${job.task}.`));
    }
    const threads = [...this.#all];
    this.#all.clear();
    this.#idle.length = 0;
    for (const thread of threads) {
      clearTimeout(thread.idle);
      if (thread.job !== null) {
        this.#release(thread.job);
        thread.job.thread = null;
        thread.job.reject(new WorkersClosed(`RPE is stopping, so ${this.#name} did not finish ${thread.job.task}.`));
      }
      thread.job = null;
    }
    for (const thread of threads) this.#retire(thread);
    await Promise.all([...this.#ending]);
  }

  #release(job: Job): void {
    if (job.started !== undefined && job.estimate) {
      this.#readers--;
      this.#decoding -= job.estimate;
    }
    this.#waiting.values().next().value?.();
    clearTimeout(job.timer);
    job.release?.();
  }

  /** Capacity is returned only on actual exit, even in a burst of cancellations. */
  #retire(thread: Thread): void {
    const exited = thread.worker.terminate();
    this.#ending.add(exited);
    const done = () => {
      this.#ending.delete(exited);
      this.#next();
    };
    void exited.then(done, done);
  }

  /**
   * A task that ran past its time: if still queued, it is removed from the queue and fails as `TaskTimedOut` without touching busy
   * threads; if already dispatched, its thread is ended (a pattern in a line may never return) and the next task starts another.
   */
  #cancel(job: Job, reason: unknown): void {
    const thread = job.thread;
    if (thread === null) {
      const at = this.#queue.indexOf(job);
      if (at < 0) return;
      this.#queue.splice(at, 1);
      this.#release(job);
      job.reject(reason);
      return;
    }
    if (thread.job !== job) return;
    this.#all.delete(thread);
    thread.job = null;
    job.thread = null;
    this.#retire(thread);
    this.#release(job);
    job.reject(reason);
  }

  /** A thread with no task waits for the next among the idle ones, and ends once it has waited the pool's idle time. */
  #rest(thread: Thread): void {
    this.#idle.push(thread);
    if (this.idleMs !== null) thread.idle = setTimeout(() => this.#end(thread), this.idleMs).unref();
  }

  /** A thread that waited the pool's idle time with no task ends; the next task starts another. */
  #end(thread: Thread): void {
    if (thread.job !== null || !this.#all.delete(thread)) return;
    const at = this.#idle.indexOf(thread);
    if (at >= 0) this.#idle.splice(at, 1);
    this.#retire(thread);
  }

  #next(): void {
    while (!this.#closed && this.#queue.length > 0) {
      const urgent = this.#queue.length > this.#backlog ? this.#queue.findIndex(job => !job.estimate) : -1;
      const index = urgent >= 0 ? urgent : this.#queue.findIndex(job => !job.estimate || !this.#readers ||
        this.#readers < this.#siblings && this.#decoding + job.estimate <= this.#decodedBytes);
      if (index < 0) return;
      let thread: Thread | null;
      try {
        thread = this.#idle.pop() ?? (this.#all.size + this.#ending.size < this.#threads ? this.#start() : null);
      } catch (error) {
        const job = this.#queue.splice(index, 1)[0]!;
        this.#release(job);
        this.#failed(job, error);
        continue;
      }
      if (thread === null) return;
      clearTimeout(thread.idle);
      const job = this.#queue.splice(index, 1)[0]!;
      job.started = performance.now();
      if (job.estimate) {
        this.#decoding += job.estimate;
        this.#readers++;
      }
      thread.job = job;
      job.thread = thread;
      thread.worker.ref();
      try {
        // Cancellation and worker errors can reject before SQLite is closed.
        // A queued job has no reader. Once dispatched only a completed reply
        // or actual exit ends the file hold, independently of the caller.
        if (job.dispatched) {
          const stopped = Promise.withResolvers<void>();
          const end = () => stopped.resolve();
          thread.worker.once("exit", end);
          job.answered = () => {
            thread.worker.off("exit", end);
            end();
          };
          job.dispatched(stopped.promise);
        }
        thread.worker.postMessage({ task: job.task, input: job.input }, [...job.transfer]);
      } catch (error) {
        job.answered?.();
        // An input that cannot be sent to a thread fails its task alone.
        this.#release(job);
        thread.job = null;
        job.thread = null;
        thread.worker.unref();
        this.#rest(thread);
        this.#failed(job, error);
      }
    }
  }

  #start(): Thread {
    const worker = new Worker(THREAD_FILE, { workerData: { [THREAD_MARK]: true } });
    const thread: Thread = { worker, job: null };
    this.#all.add(thread);
    // What the pool shares comes first, so a thread holds it before its first task.
    for (const [name, value] of this.#shared) worker.postMessage({ share: name, value });
    worker.on("message", (answer: Answer) => {
      if (!this.#all.has(thread)) return;
      const job = thread.job;
      thread.job = null;
      worker.unref();
      if (this.#all.has(thread)) this.#rest(thread);
      if (job !== null) {
        this.#release(job);
        job.thread = null;
        job.answered?.();
        if (answer.ok) job.resolve(answer.output);
        else this.#failed(job, new TaskFailed(job.task, answer.name, answer.message));
      }
      this.#next();
    });
    const lost = (why: string, exited = false): void => {
      if (!this.#all.delete(thread)) return;
      clearTimeout(thread.idle);
      const at = this.#idle.indexOf(thread);
      if (at >= 0) this.#idle.splice(at, 1);
      const job = thread.job;
      thread.job = null;
      if (job !== null) {
        this.#release(job);
        job.thread = null;
        if (job.dispatched && !exited) this.#retire(thread);
        this.#failed(job, new Error(`${this.#name} lost the thread running ${job.task}: ${why}`));
      } else this.#log.warn("a worker thread ended", { workers: this.#name, why });
      this.#next();
    };
    worker.on("error", (error: unknown) => lost(error instanceof Error ? error.message : String(error)));
    worker.on("exit", (code: number) => lost(`it ended with code ${code}`, true));
    return thread;
  }

  #failed(job: Job, error: unknown): void {
    const privateRead = job.task === "chatRead" || job.task === "gmThings" || job.task === "earlierTalk" || job.task === "bookPage" || job.task === "loreRead" || job.task === "loreSearch" || job.task === "worldQuery" || job.task === "parseJson";
    this.#log.warn("a task failed on a worker thread", { workers: this.#name, task: job.task, error: privateRead ? "unavailable" : error instanceof Error ? error.message : String(error) });
    job.reject(error);
  }
}

/** What a thread is told or asked: a value to hold (`Workers.share`), or a task of the list. */
type Asked = { share: SharedName; value: unknown } | { task: TaskName; input: unknown };

/** On a thread RPE started: a message is a shared value to hold, or a task of the list, answered with its output or its failure. They are served one at a time, in the order they came. */
function serveTasks(): void {
  const port = parentPort;
  if (port === null) return;
  const held = new Set<SharedName>();
  /** What a shared value that could not be held did: the next task fails with it, and says what it is. */
  let broken: unknown = null;
  const hold = async (name: SharedName, value: unknown): Promise<void> => {
    try {
      await (SHARED[name] as (value: unknown) => unknown)(value);
      held.add(name);
      broken = null;
    } catch (error) {
      broken = error;
    }
  };
  const serve = async (asked: Asked): Promise<void> => {
    if ("share" in asked) return await hold(asked.share, asked.value);
    let answer: Answer;
    try {
      const run = TASKS[asked.task] as ((input: unknown) => unknown) | undefined;
      if (run === undefined) throw new Error(`There is no task ${String(asked.task)}.`);
      if (broken !== null) throw broken;
      // A pool that shared nothing leaves a thread the shipped files' values, the same loaders' as the main thread's.
      for (const name of Object.keys(SHARED) as SharedName[]) if (!held.has(name)) await hold(name, await SHARED_SHIPPED[name]());
      if (broken !== null) throw broken;
      answer = { ok: true, output: await run(asked.input) };
    } catch (error) {
      answer = { ok: false, name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(answer);
  };
  let served: Promise<void> = Promise.resolve();
  port.on("message", (asked: Asked) => {
    served = served.then(() => serve(asked));
  });
}

/** Whether this thread is one RPE started for its tasks. */
export const ON_WORKER_THREAD = !isMainThread && typeof workerData === "object" && workerData !== null && THREAD_MARK in workerData && workerData[THREAD_MARK] === true;

if (ON_WORKER_THREAD) serveTasks();
