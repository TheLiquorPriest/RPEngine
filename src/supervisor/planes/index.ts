// CORE §§1.2–1.3. Kernel operations are inert declarations until admitted on their owning plane.
import { AsyncLocalStorage } from "node:async_hooks";
import { compile, type Schema } from "@earendil-works/pi-schema";
import { NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@earendil-works/pi-telemetry";
import {
  Deadline, assertDownwardPlaneCall, enterWorkerPlane, localPlane, PlaneHierarchyError, timeoutError,
  type ExecutionPlane, type RunOptions,
} from "../ipc";
import { ActorWorkerPool, type ActorPoolOptions, type InlineCodemodeSandbox } from "../pools/actor-pool";
import { TerminalWorkerPool, type TerminalPoolOptions, type LeafPlane } from "../pools/terminal-pool";
import { BlueprintWorkerPool } from "../pools/blueprint-pool";

export { PLANE_DEPTH, PlaneHierarchyError, assertDownwardPlaneCall, type ExecutionPlane } from "../ipc";

const planeBrand = Symbol("execution plane");
const minted = new WeakSet<object>();
const active = new AsyncLocalStorage<ExecCtxBase<ExecutionPlane>>();

export interface ExecCtxBase<P extends ExecutionPlane> {
  readonly [planeBrand]: P;
  readonly plane: P;
  readonly signal: AbortSignal;
  readonly deadlineAtMs: number;
  readonly memoryBudgetMiB: number;
  readonly telemetry: TelemetryContext;
  readonly actorKey?: string;
  readonly dispatch: KernelSupervisor["dispatch"];
  readonly guard: (call: Parameters<InlineCodemodeSandbox["execute"]>[0]) => Promise<unknown>;
}

export type ControlMainCtx = ExecCtxBase<"control-main">;
export type ActorWorkerCtx = ExecCtxBase<"worker-actor">;
export type TerminalWorkerCtx = ExecCtxBase<"worker-terminal">;
export type BlueprintHostCtx = ExecCtxBase<"worker-blueprint">;

export interface WorkerOperation {
  readonly name: string;
  /** A trusted module exporting this named operation. Functions and closures never cross IPC. */
  readonly moduleUrl?: string;
}

interface BaseSpec<P extends ExecutionPlane, In> extends WorkerOperation {
  readonly plane: P;
  readonly inputSchema: Schema<In>;
}

export interface SyncOpSpec<P extends ExecutionPlane, In, Out> extends BaseSpec<P, In> {
  readonly maxSyncCpuMs: number;
  readonly fn: (ctx: ExecCtxBase<P>, input: In) => Out & ([Extract<Out, PromiseLike<unknown>>] extends [never] ? unknown : never);
}

export interface AsyncOpSpec<P extends ExecutionPlane, In, Out> extends BaseSpec<P, In> {
  readonly timeoutMs: number;
  readonly memoryBudgetMiB: number;
  readonly maxInputBytes: number;
  readonly fn: (ctx: ExecCtxBase<P>, input: In) => Promise<Out>;
}

type Op<P extends ExecutionPlane, I, O> = SyncOpSpec<P, I, O> | AsyncOpSpec<P, I, O>;
type Registered = BaseSpec<ExecutionPlane, unknown>;
const validators = new WeakMap<object, (input: unknown) => boolean>();

function checkInput(op: object & { name: string; maxInputBytes?: number }, input: unknown) {
  if (op.maxInputBytes !== undefined) {
    let binary = 0;
    const size = ArrayBuffer.isView(input) || input instanceof ArrayBuffer ? input.byteLength
      : typeof input === "string" ? Buffer.byteLength(input)
      : Buffer.byteLength(JSON.stringify(input, (_, item) => {
        if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) {
          binary += item.byteLength;
          return "";
        }
        return typeof item === "bigint" ? item.toString() : item;
      }) ?? "");
    if (size + binary > op.maxInputBytes) throw new RangeError(`${op.name} exceeded maxInputBytes`);
  }
  if (!validators.get(op)?.(input)) throw new TypeError(`${op.name} input failed schema validation`);
}

function checkContext(ctx: ExecCtxBase<ExecutionPlane>, plane: ExecutionPlane) {
  if (!minted.has(ctx) || ctx.plane !== plane || localPlane() !== plane) throw new PlaneHierarchyError("Wrong execution plane");
  ctx.signal.throwIfAborted();
  if (Date.now() >= ctx.deadlineAtMs) throw timeoutError();
}

function declare<T extends BaseSpec<ExecutionPlane, unknown>>(op: T): T {
  if (!op.name || typeof op.name !== "string") throw new TypeError("An operation needs a name");
  validators.set(op, compile(op.inputSchema).check);
  return Object.freeze(op);
}

export function defineSyncOp<P extends ExecutionPlane, In, Out>(spec: SyncOpSpec<P, In, Out>): SyncOpSpec<P, In, Out> {
  const { fn, maxSyncCpuMs, name, plane } = spec;
  if (!(maxSyncCpuMs > 0 && Number.isFinite(maxSyncCpuMs)) || (plane === "control-main" && maxSyncCpuMs > 2)) {
    throw new RangeError(`Invalid maxSyncCpuMs for ${plane}`);
  }
  if (fn.constructor.name === "AsyncFunction") throw new TypeError("A sync operation cannot return a Promise");
  const op: SyncOpSpec<P, In, Out> = { ...spec, fn(ctx, input) {
    const start = performance.now();
    checkContext(ctx, plane);
    checkInput(op, input);
    const result = fn(ctx, input);
    if (result != null && typeof Reflect.get(Object(result), "then") === "function") {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError("A sync operation returned a Promise");
    }
    checkContext(ctx, plane);
    if (performance.now() - start >= maxSyncCpuMs) throw new RangeError(`${name} exceeded maxSyncCpuMs`);
    return result;
  } };
  return declare(op);
}

export function defineAsyncOp<P extends ExecutionPlane, In, Out>(spec: AsyncOpSpec<P, In, Out>): AsyncOpSpec<P, In, Out> {
  const { timeoutMs, memoryBudgetMiB, maxInputBytes, plane, fn } = spec;
  if (![timeoutMs, memoryBudgetMiB, maxInputBytes].every(n => Number.isFinite(n) && n > 0)
    || !Number.isSafeInteger(maxInputBytes)) throw new RangeError("Invalid async operation budgets");
  const op: AsyncOpSpec<P, In, Out> = { ...spec, async fn(ctx, input) {
    checkContext(ctx, plane);
    checkInput(op, input);
    const result = await fn(ctx, input);
    checkContext(ctx, plane);
    return result;
  } };
  return declare(op);
}

export interface SupervisorOptions {
  actors?: ActorPoolOptions;
  terminal?: TerminalPoolOptions;
  blueprint?: TerminalPoolOptions;
  telemetry?: TelemetryContext;
  memoryBudgetMiB?: number;
}

export interface ExecuteOptions extends RunOptions {
  telemetry?: TelemetryContext;
  actorKey?: string;
}

export class KernelSupervisor implements AsyncDisposable {
  private readonly operations = new Map<string, { op: Registered; moduleUrl?: string }>();
  private readonly shutdown = new AbortController();
  private readonly plane = localPlane();
  private actors?: ActorWorkerPool;
  private terminal?: TerminalWorkerPool;
  private blueprint?: BlueprintWorkerPool;
  private tasks = 0;
  private closing?: Promise<void>;

  constructor(private readonly options: SupervisorOptions = {}, private readonly arena?: InlineCodemodeSandbox) {
    if (this.plane === "control-main") {
      this.actors = new ActorWorkerPool(options.actors ?? {
        maxActors: 4, idleTtlMs: 60_000, heartbeatMs: 5_000, maxRssMiB: 512, telemetry: options.telemetry,
      });
      this.terminal = new TerminalWorkerPool(options.terminal);
      this.blueprint = new BlueprintWorkerPool(options.blueprint);
    }
  }

  private register<P extends ExecutionPlane, I, O>(op: Op<P, I, O>, moduleUrl?: string) {
    this.shutdown.signal.throwIfAborted();
    if (!validators.has(op)) throw new Error("Expected a declared operation");
    if (this.operations.has(op.name)) throw new Error(`Duplicate operation ${op.name}`);
    this.operations.set(op.name, { op, moduleUrl: moduleUrl ?? op.moduleUrl });
    return op;
  }

  registerSyncOp<P extends ExecutionPlane, I, O>(op: SyncOpSpec<P, I, O>, moduleUrl?: string) {
    this.register(op, moduleUrl);
    return op;
  }

  registerAsyncOp<P extends ExecutionPlane, I, O>(op: AsyncOpSpec<P, I, O>, moduleUrl?: string) {
    this.register(op, moduleUrl);
    return op;
  }

  private lookup<P extends ExecutionPlane, I, O>(value: string | Op<P, I, O>): Op<P, I, O> {
    this.shutdown.signal.throwIfAborted();
    if (typeof value !== "string") {
      if (!validators.has(value)) throw new TypeError("Undeclared operation");
      return value;
    }
    const entry = this.operations.get(value);
    if (!entry) throw new Error(`Unknown operation ${value}`);
    return entry.op as Op<P, I, O>;
  }

  private createExecContext<P extends ExecutionPlane>(plane: P, deadline: Deadline, memoryBudgetMiB: number,
    options: ExecuteOptions, telemetry: TelemetryContext): ExecCtxBase<P> {
    if (plane !== this.plane) throw new PlaneHierarchyError("Use dispatch across planes");
    const parent = active.getStore();
    const ctx: ExecCtxBase<P> = Object.freeze({
      [planeBrand]: plane, plane, signal: deadline.signal, deadlineAtMs: deadline.deadlineAtMs,
      memoryBudgetMiB: Math.min(memoryBudgetMiB, parent?.memoryBudgetMiB ?? Infinity), telemetry,
      actorKey: parent?.actorKey ?? options.actorKey, dispatch: this.dispatch.bind(this),
      guard: async (call: Parameters<InlineCodemodeSandbox["execute"]>[0]) => {
        checkContext(ctx, plane);
        if (!this.arena) throw new PlaneHierarchyError("No guard on this plane");
        return this.arena.execute(call, ctx.signal);
      },
    });
    minted.add(ctx);
    return ctx;
  }

  private deadline(options: ExecuteOptions, timeoutMs: number) {
    const parent = active.getStore();
    const signals = [this.shutdown.signal, parent?.signal, options.signal].filter(v => v !== undefined);
    return new Deadline({
      signal: AbortSignal.any(signals),
      deadlineAtMs: Math.min(options.deadlineAtMs ?? Infinity, parent?.deadlineAtMs ?? Infinity),
      timeoutMs: Math.min(options.timeoutMs ?? Infinity, timeoutMs),
    });
  }

  runSync<P extends ExecutionPlane, I, O>(value: SyncOpSpec<P, I, O> | string, input: I, options: ExecuteOptions = {}): O {
    const op = this.lookup<P, I, O>(value);
    if (!("maxSyncCpuMs" in op)) throw new TypeError("Expected a sync operation");
    using deadline = this.deadline(options, Math.ceil(op.maxSyncCpuMs) + 1);
    const telemetry = active.getStore()?.telemetry ?? options.telemetry ?? this.options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    const ctx = this.createExecContext(op.plane, deadline, this.options.memoryBudgetMiB ?? 256, options, telemetry);
    return active.run(ctx, () => op.fn(ctx, input));
  }

  async runAsync<P extends ExecutionPlane, I, O>(value: AsyncOpSpec<P, I, O> | string, input: I,
    options: ExecuteOptions = {}): Promise<O> {
    const op = this.lookup<P, I, O>(value);
    if (!("timeoutMs" in op)) throw new TypeError("Expected an async operation");
    using deadline = this.deadline(options, op.timeoutMs);
    deadline.signal.throwIfAborted();
    const telemetry = active.getStore()?.telemetry ?? options.telemetry ?? this.options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    this.tasks++;
    try {
      return await deadline.wait(telemetry.startSpan({ name: "rpe.kernel.run", attributes: { op: op.name, plane: op.plane } },
        span => {
          const ctx = this.createExecContext(op.plane, deadline, op.memoryBudgetMiB, options, span);
          return active.run(ctx, () => op.fn(ctx, input));
        }));
    } finally {
      this.tasks--;
    }
  }

  async dispatch<P extends ExecutionPlane, I, O>(value: Op<P, I, O> | string, input: I,
    options: ExecuteOptions = {}): Promise<O> {
    const op = this.lookup(value);
    assertDownwardPlaneCall(this.plane, op.plane);
    const entry = this.operations.get(op.name);
    const moduleUrl = op.moduleUrl ?? (entry?.op === op ? entry.moduleUrl : undefined);
    if (!moduleUrl) throw new Error(`Register the exporting module URL for ${op.name}`);
    const task = { name: op.name, moduleUrl };
    using deadline = this.deadline(options, "timeoutMs" in op ? op.timeoutMs : 30_000);
    deadline.signal.throwIfAborted();
    checkInput(op, input);
    const telemetry = active.getStore()?.telemetry ?? options.telemetry ?? this.options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    const run = { signal: deadline.signal, deadlineAtMs: deadline.deadlineAtMs, telemetry };
    return await deadline.wait(telemetry.startSpan<O>({ name: "rpe.kernel.dispatch", attributes: { op: op.name, plane: op.plane } },
      async span => {
        if (op.plane === "worker-actor") {
          if (!options.actorKey || !this.actors) throw new Error("Actor key required");
          await using actor = await this.actors.lease(options.actorKey, { ...run, telemetry: span });
          return await actor.value.run(task, input) as O;
        }
        // An actor's depth-2 workers are children of that actor. No RPC back up to control.
        const pool = op.plane === "worker-terminal"
          ? this.terminal ??= new TerminalWorkerPool(this.options.terminal)
          : this.blueprint ??= new BlueprintWorkerPool(this.options.blueprint);
        return await pool.run(task, input, run) as O;
      }));
  }

  /** Worker bootstrap resolves a server-owned export. Guest/user payloads cannot select imports. */
  async receive(request: WorkerOperation, input: unknown, options: ExecuteOptions) {
    if (this.plane === "control-main" || !request.moduleUrl) throw new PlaneHierarchyError("Worker module required");
    let entry = this.operations.get(request.name);
    if (!entry) {
      const exports = await import(request.moduleUrl);
      const op = Object.values(exports).find((v): v is Registered => typeof v === "object" && v !== null &&
        validators.has(v) && "name" in v && v.name === request.name);
      if (!op || op.plane !== this.plane) throw new Error(`No matching ${this.plane} export for ${request.name}`);
      this.operations.set(op.name, { op, moduleUrl: request.moduleUrl });
      entry = this.operations.get(request.name)!;
    }
    if (entry.moduleUrl !== request.moduleUrl) throw new Error("Operation module mismatch");
    return "timeoutMs" in entry.op ? this.runAsync(request.name, input, options) : this.runSync(request.name, input, options);
  }

  private poolStats(plane: LeafPlane) {
    const pool = plane === "worker-terminal" ? this.terminal : this.blueprint;
    if (!pool) return;
    const total = pool.stats();
    for (const { actorKey, snapshot } of this.actors?.childStats(plane) ?? []) {
      for (const field of ["spawned", "terminated", "completed", "maxWorkers", "workers", "queued"] as const) {
        total[field] += snapshot[field];
      }
      total.tasks.push(...snapshot.tasks.map(task => ({ ...task, actorKey })));
      total.leases.push(...snapshot.leases.map(lease => ({ ...lease, actorKey })));
    }
    return total;
  }

  resources() {
    const usage = process.memoryUsage();
    return {
      "control-main": { rssMiB: usage.rss / 1048576, heapMiB: usage.heapUsed / 1048576, activeTasks: this.tasks },
      "worker-actor": this.actors?.stats(),
      "worker-terminal": this.poolStats("worker-terminal"),
      "worker-blueprint": { ...this.poolStats("worker-blueprint"), maxHeapMiB: 32, maxFuel: 5_000_000 },
    };
  }

  async cancel(id: string): Promise<boolean> {
    return this.terminal?.cancel(id) || this.blueprint?.cancel(id) || this.actors?.cancel(id) || false;
  }

  close() {
    this.shutdown.abort();
    return this.closing ??= Promise.all([this.actors?.close(), this.terminal?.close(), this.blueprint?.close()])
      .then(() => { this.operations.clear(); this.arena?.[Symbol.dispose](); });
  }

  [Symbol.asyncDispose]() { return this.close(); }
}

export function startWorkerPlane(plane: Exclude<ExecutionPlane, "control-main">, arena?: InlineCodemodeSandbox,
  onResources?: TerminalPoolOptions["onResources"]) {
  enterWorkerPlane(plane);
  return new KernelSupervisor({ terminal: { onResources }, blueprint: { onResources } }, arena);
}
