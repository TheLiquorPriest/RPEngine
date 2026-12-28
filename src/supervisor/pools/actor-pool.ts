// CORE §§1.2–1.3. Session affinity and bounded leases, with Chord as the only actor RPC.
import { EventEmitter } from "node:events";
import { arr, bool, bytes, createHost, hostKind, ipcLink, method, num, obj, oneOf, remote, str, type Reference } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal, withTelemetry } from "@earendil-works/chord/context";
import { NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@earendil-works/pi-telemetry";
import {
  AsyncDisposableHandle, Deadline, TrackedTimerRegistry, TRANSFERABLE_THRESHOLD_BYTES,
  decodeIpcPayload, deserializeStructuredError, encodeIpcPayload, serializeStructuredError,
  assertDownwardPlaneCall, localPlane, workerEntryUrl, type StructuredError, type RunOptions,
} from "../ipc";
import type { LeafPlane, PoolStats } from "./terminal-pool";
import type { WorkerOperation } from "../planes";
import type { BlueprintCall } from "./sandbox";
export { InlineCodemodeSandbox, BlueprintFault, type BlueprintCall } from "./sandbox";

export const ActorKind = hostKind("rpe.actor", {});
export const ActorContract = remote("rpe.actor.kernel", {
  version: 1, params: {}, hostAddress: () => ActorKind({}),
  methods: {
    execute: method(bytes(), bytes()), heartbeat: method(obj({}), obj({ heapMiB: num(), rssMiB: num() })),
    cancel: method(str(), bool()), drain: method(obj({}), num()),
  },
  events: {
    resources: obj({
      plane: oneOf("worker-terminal", "worker-blueprint"),
      snapshot: obj({
        spawned: num(), terminated: num(), completed: num(), maxWorkers: num(), workers: num(), queued: num(),
        leases: arr(obj({ id: num(), active: bool(), jobsRun: num(), processedBytes: num(), heapMiB: num() })),
        tasks: arr(obj({ id: str(), name: str(), startMs: num() })),
      }),
    }),
  },
});

// Bun worker channels carry Chord binary frames. Only exclusive, whole buffers can be transferred.
export function actorLink(post: (frame: Uint8Array, transfer: ArrayBuffer[]) => void) {
  class Port extends EventEmitter {
    connected = true;
    send(frame: Uint8Array, sent: (error: Error | null) => void) {
      const buffer = frame.buffer;
      post(frame, buffer instanceof ArrayBuffer && buffer.byteLength === frame.byteLength &&
        frame.byteLength > TRANSFERABLE_THRESHOLD_BYTES ? [buffer] : []);
      sent(null);
      return true;
    }
    disconnect() {
      this.connected = false;
      this.emit("disconnect");
    }
  }
  const port = new Port();
  return { link: ipcLink(port), deliver: (frame: Uint8Array) => port.emit("message", frame) };
}

export function actorFrame(input: unknown): Uint8Array {
  // The outer record always uses the structured codec, including when the op result is binary.
  return new Uint8Array(encodeIpcPayload({ input }).payload);
}

export function readActorFrame<T>(frame: Uint8Array): T {
  const payload = frame.slice().buffer;
  return decodeIpcPayload<{ input: T }>({ payload, format: "structured", transfer: [], byteLength: payload.byteLength }).input;
}

export interface ActorRequest {
  actorKey: string;
  op: WorkerOperation;
  input: unknown;
  deadlineAtMs: number;
}

export type ActorLifecycle = "spawning" | "ready" | "active" | "draining" | "terminated";
export interface ActorPoolOptions {
  maxActors: number;
  idleTtlMs: number;
  maxRssMiB: number;
  heartbeatMs: number;
  workerUrl?: URL;
  telemetry?: TelemetryContext;
  onState?: (key: string, state: ActorLifecycle) => void;
}

type Actor = {
  key: string;
  state: ActorLifecycle;
  activeRuns: number;
  lastIdle: number;
  heapMiB: number;
  rssMiB: number;
  worker: Worker;
  host: ReturnType<typeof createHost>;
  ready: PromiseWithResolvers<Reference<typeof ActorContract>>;
  reference?: Reference<typeof ActorContract>;
  pinging: boolean;
  children: Partial<Record<LeafPlane, PoolStats>>;
  stopping?: Promise<void>;
  idleTimer?: ReturnType<typeof setTimeout>;
};

export class ActorWorkerPool implements AsyncDisposable {
  private readonly actors = new Map<string, Actor>();
  private readonly idleWaiters = new Set<() => void>();
  private readonly timers = new TrackedTimerRegistry();
  private readonly shutdown = new AbortController();
  private spawned = 0;
  private terminated = 0;
  private forcedTerminations = 0;
  private readonly telemetry: TelemetryContext;

  constructor(private readonly options: ActorPoolOptions) {
    assertDownwardPlaneCall(localPlane(), "worker-actor");
    const { maxActors, idleTtlMs, maxRssMiB, heartbeatMs } = options;
    if (![maxActors, idleTtlMs, heartbeatMs].every(n => Number.isSafeInteger(n) && n > 0)
      || !(Number.isFinite(maxRssMiB) && maxRssMiB > 0)) throw new RangeError("Invalid actor watermarks");
    this.telemetry = options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
    this.timers.scheduleInterval(() => {
      for (const actor of this.actors.values()) {
        if (actor.reference && !actor.stopping && !actor.pinging) void this.heartbeat(actor);
      }
    }, heartbeatMs);
  }

  private async heartbeat(actor: Actor) {
    actor.pinging = true;
    try {
      using deadline = new Deadline({ timeoutMs: this.options.heartbeatMs }, { signal: this.shutdown.signal });
      const metrics = await deadline.wait(actor.reference!.heartbeat({}, withAbortSignal(deadline.signal, BACKGROUND_CONTEXT)));
      actor.heapMiB = metrics.heapMiB;
      actor.rssMiB = metrics.rssMiB;
      if (!actor.activeRuns && actor.rssMiB > this.options.maxRssMiB) await this.stop(actor);
    } catch (error) {
      await this.stop(actor, error);
    } finally {
      actor.pinging = false;
    }
  }

  private transition(actor: Actor, state: ActorLifecycle) {
    actor.state = state;
    this.options.onState?.(actor.key, state);
  }

  private spawn(key: string): Actor {
    const worker = new Worker(this.options.workerUrl ?? workerEntryUrl("actor"),
      { name: "worker-actor", smol: true });
    const wire = actorLink((frame, transfer) => worker.postMessage(frame, transfer));
    const host = createHost({ telemetry: this.telemetry, onError: error => {
      if (!actor.stopping) void this.stop(actor, deserializeStructuredError(serializeStructuredError(error)));
    } });
    const actor: Actor = {
      key, worker, host, ready: Promise.withResolvers(), state: "spawning", activeRuns: 0,
      lastIdle: performance.now(), heapMiB: 0, rssMiB: 0, pinging: false, children: {},
    };
    this.spawned++;
    this.actors.set(key, actor);
    this.transition(actor, "spawning");
    worker.onerror = event => {
      event.preventDefault();
      void this.stop(actor, event.error ?? new Error(event.message));
    };
    worker.addEventListener("close", () => { void this.stop(actor, new Error("Actor exited")); });
    worker.onmessage = async ({ data }) => {
      if (data instanceof Uint8Array) return wire.deliver(data);
      if (actor.stopping) return;
      if (data.error) return this.stop(actor, deserializeStructuredError(data.error));
      try {
        await host.load([], BACKGROUND_CONTEXT);
        host.connect(wire.link, { principal: { kind: "actor" }, trusted: true }, BACKGROUND_CONTEXT);
        const ref = await host.get(ActorContract, {}, withAbortSignal(this.shutdown.signal, BACKGROUND_CONTEXT));
        if (actor.stopping) return ref.release();
        await ref.resources.on(({ value: { plane, snapshot } }) => {
          actor.children[plane] = snapshot;
        }, withAbortSignal(this.shutdown.signal, BACKGROUND_CONTEXT));
        if (actor.stopping) return ref.release();
        actor.heapMiB = data.heapMiB;
        actor.rssMiB = data.rssMiB;
        actor.reference = ref;
        this.transition(actor, "ready");
        actor.ready.resolve(ref);
      } catch (error) {
        await this.stop(actor, error);
      }
    };
    return actor;
  }

  private notifyIdle() {
    for (const wake of this.idleWaiters) wake();
    this.idleWaiters.clear();
  }

  private stop(actor: Actor, reason?: unknown) {
    return actor.stopping ??= (async () => {
      this.transition(actor, "draining");
      if (actor.idleTimer) this.timers.cancel(actor.idleTimer);
      actor.ready.reject(reason ?? new Error("Actor stopped"));
      if (!reason && actor.reference) {
        // Dispose child workers and QuickJS before retiring this actor. A wedged isolate
        // gets at most one heartbeat to acknowledge, then termination owns reclamation.
        using deadline = new Deadline({ timeoutMs: this.options.heartbeatMs });
        try {
          const remaining = await deadline.wait(actor.reference.drain({}, withAbortSignal(deadline.signal, BACKGROUND_CONTEXT)));
          if (remaining) this.forcedTerminations++;
        } catch {
          this.forcedTerminations++;
        }
      } else if (reason) this.forcedTerminations++;
      actor.reference?.release();
      actor.worker.terminate();
      try {
        await actor.host.close(BACKGROUND_CONTEXT);
      } finally {
        this.actors.delete(actor.key);
        this.notifyIdle();
        this.terminated++;
        this.transition(actor, "terminated");
      }
    })();
  }

  private release(actor: Actor) {
    if (--actor.activeRuns) return;
    this.notifyIdle();
    if (actor.stopping) return;
    if (!actor.reference || actor.rssMiB > this.options.maxRssMiB) return this.stop(actor);
    this.transition(actor, "ready");
    actor.lastIdle = performance.now();
    actor.idleTimer = this.timers.scheduleTimeout(() => { void this.stop(actor); }, this.options.idleTtlMs);
  }

  async lease(actorKey: string, options: RunOptions & { telemetry?: TelemetryContext } = {}) {
    assertDownwardPlaneCall(localPlane(), "worker-actor");
    const deadline = new Deadline(options, { signal: this.shutdown.signal });
    let current: Actor | undefined;
    try {
      for (;;) {
        deadline.signal.throwIfAborted();
        const existing = this.actors.get(actorKey);
        if (existing?.stopping) {
          await deadline.wait(existing.stopping);
          continue;
        }
        if (existing || this.actors.size < this.options.maxActors) {
          current = existing ?? this.spawn(actorKey);
          break;
        }
        const idle = [...this.actors.values()].filter(a => !a.stopping && a.activeRuns === 0).sort((a, b) => a.lastIdle - b.lastIdle);
        if (!idle.length) {
          const { promise, resolve } = Promise.withResolvers<void>();
          this.idleWaiters.add(resolve);
          try { await deadline.wait(promise); }
          finally { this.idleWaiters.delete(resolve); }
          continue;
        }
        await deadline.wait(this.stop(idle[0]));
      }
      const actor = current;
      actor.activeRuns++;
      if (actor.idleTimer) this.timers.cancel(actor.idleTimer);
      const ref = await deadline.wait(actor.ready.promise);
      if (actor.stopping) throw new Error("Actor stopped");
      if (actor.state !== "active") this.transition(actor, "active");
      const run = (op: WorkerOperation, input: unknown) => (options.telemetry ?? this.telemetry)
        .startSpan({ name: "rpe.actor.lease" }, async span => {
          deadline.signal.throwIfAborted();
          const frame = actorFrame({
            op: { name: op.name, moduleUrl: op.moduleUrl }, actorKey, input, deadlineAtMs: deadline.deadlineAtMs,
          } satisfies ActorRequest);
          const context = withTelemetry(span, withAbortSignal(deadline.signal, BACKGROUND_CONTEXT));
          const result = readActorFrame<{ error?: StructuredError; value?: unknown }>(await deadline.wait(ref.execute(frame, context)));
          if (result.error) throw deserializeStructuredError(result.error);
          return result.value;
        });
      const guard = (call: BlueprintCall) => run({ name: "guard.invoke" }, call);
      return new AsyncDisposableHandle({ actorKey, run, guard }, () => {
        deadline[Symbol.dispose]();
        return this.release(actor);
      });
    } catch (error) {
      deadline[Symbol.dispose]();
      if (current) await this.release(current);
      throw error;
    }
  }

  peek(actorKey: string) {
    const actor = this.actors.get(actorKey);
    if (!actor) return undefined;
    const { state, activeRuns, heapMiB, rssMiB } = actor;
    return { actorKey, state, activeRuns, heapMiB, rssMiB };
  }

  childStats(plane: LeafPlane) {
    const children: { actorKey: string; snapshot: PoolStats }[] = [];
    for (const { key, children: pools } of this.actors.values()) {
      const snapshot = pools[plane];
      if (snapshot) children.push({ actorKey: key, snapshot });
    }
    return children;
  }

  async cancel(id: string) {
    for (const actor of this.actors.values()) {
      if (actor.stopping || !actor.reference ||
        !Object.values(actor.children).some(pool => pool.tasks.some(task => task.id === id))) continue;
      using deadline = new Deadline({ timeoutMs: this.options.heartbeatMs }, { signal: this.shutdown.signal });
      return await deadline.wait(actor.reference.cancel(id, withAbortSignal(deadline.signal, BACKGROUND_CONTEXT)));
    }
    return false;
  }

  stats() {
    return { spawned: this.spawned, terminated: this.terminated, maxActors: this.options.maxActors,
      forcedTerminations: this.forcedTerminations, actors: Array.from(this.actors.keys(), key => this.peek(key)!) };
  }

  async close() {
    this.shutdown.abort();
    this.timers[Symbol.dispose]();
    await Promise.all(Array.from(this.actors.values(), actor => this.stop(actor)));
  }

  [Symbol.asyncDispose]() { return this.close(); }
}
