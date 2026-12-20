// CORE §§1.2–1.3. Ownership across Bun isolates, structured failure and scoped resources.
import { deserialize, serialize } from "bun:jsc";
import { planeState } from "../planes/state";

export const TRANSFERABLE_THRESHOLD_BYTES = 32_768;

export interface IpcPayload {
  readonly payload: ArrayBuffer;
  readonly format: "buffer" | "bytes" | "text" | "structured";
  readonly transfer: ArrayBuffer[];
  readonly byteLength: number;
}

export function encodeIpcPayload(value: unknown): IpcPayload {
  let format: IpcPayload["format"];
  let payload: ArrayBuffer;
  if (value instanceof ArrayBuffer) {
    format = "buffer";
    payload = value;
  } else if (value instanceof Uint8Array) {
    format = "bytes";
    // Slices must not detach or disclose the rest of their backing store.
    payload = value.byteLength === value.buffer.byteLength && value.buffer instanceof ArrayBuffer
      ? value.buffer : new Uint8Array(value).buffer;
  } else if (typeof value === "string") {
    format = "text";
    payload = new TextEncoder().encode(value).buffer;
  } else {
    // JSC serializes bigint, typed arrays and cyclic graphs into shared memory. Move the
    // encoded bytes to exclusive storage before transfer. No JSON parse on the read plane.
    format = "structured";
    payload = new Uint8Array(serialize(value)).slice().buffer;
  }
  const byteLength = payload.byteLength;
  return { payload, format, byteLength, transfer: byteLength > TRANSFERABLE_THRESHOLD_BYTES ? [payload] : [] };
}

export function decodeIpcPayload<T = unknown>({ payload, format }: IpcPayload): T {
  switch (format) {
    case "buffer": return payload as T;
    case "bytes": return new Uint8Array(payload) as T;
    case "text": return new TextDecoder("utf-8", { ignoreBOM: true }).decode(payload) as T;
    case "structured": return deserialize(payload);
    default: throw new TypeError("Unsupported IPC format");
  }
}

export interface StructuredError {
  name: string;
  message: string;
  stack?: string;
  fields?: Record<string, unknown>;
  cause?: StructuredError;
}

function errorData(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === "string") return value.replaceAll("[object Object]", "Object");
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol" || typeof value === "function") return typeof value;
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  if (depth >= 12) return "[nested error]";
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => errorData(item, seen, depth + 1));
  const entries = Object.entries(Object.getOwnPropertyDescriptors(value))
    .filter(([, d]) => d.enumerable && "value" in d)
    .map(([key, d]) => [key, errorData(d.value, seen, depth + 1)]);
  const fields = Object.fromEntries(entries);
  if (value instanceof Error) {
    fields.name = errorData(value.name, seen, depth + 1);
    fields.message = errorData(value.message, seen, depth + 1);
  }
  return fields;
}

function describe(value: unknown): string {
  const data = errorData(value);
  return typeof data === "string" ? data : JSON.stringify(data) ?? typeof value;
}

export function serializeStructuredError(value: unknown, depth = 0): StructuredError {
  try {
    if (!value || typeof value !== "object") return { name: "Error", message: describe(value) };
    const { name, message, stack, cause } = value as Record<string, unknown>;
    const fields = errorData(value) as Record<string, unknown>;
    for (const key of ["name", "message", "stack", "cause"]) delete fields[key];
    return {
      name: typeof name === "string" ? describe(name) : "Error",
      message: describe(message ?? value),
      ...(typeof stack === "string" && { stack: describe(stack) }),
      ...(Object.keys(fields).length && { fields }),
      ...(cause !== undefined && depth < 5 && { cause: serializeStructuredError(cause, depth + 1) }),
    };
  } catch {
    return { name: "Error", message: "Unserializable error" };
  }
}

export function deserializeStructuredError(error: StructuredError): Error {
  const Kind = error.name === "PlaneHierarchyError" ? PlaneHierarchyError : Error;
  const result: Error = new Kind(error.message, error.cause && { cause: deserializeStructuredError(error.cause) });
  result.name = error.name;
  if (error.stack) result.stack = error.stack;
  for (const [key, value] of Object.entries(error.fields ?? {})) {
    if (!(key in result)) Object.defineProperty(result, key, { value, enumerable: true });
  }
  return result;
}

export class DisposableHandle<T> implements Disposable {
  private disposed = false;
  constructor(readonly value: T, private release: (value: T) => void) {}
  [Symbol.dispose]() {
    if (this.disposed) return;
    this.disposed = true;
    this.release(this.value);
  }
}

export class AsyncDisposableHandle<T> implements AsyncDisposable {
  private closing?: Promise<void>;
  constructor(readonly value: T, private release: (value: T) => void | Promise<void>) {}
  [Symbol.asyncDispose]() {
    return this.closing ??= Promise.resolve().then(() => this.release(this.value));
  }
}

type Timer = ReturnType<typeof setTimeout>;

export class TrackedTimerRegistry implements Disposable {
  private readonly timers = new Set<Timer>();
  private closed = false;
  get size() { return this.timers.size; }

  scheduleTimeout(fn: () => void, ms: number) {
    if (this.closed) throw new Error("Timer registry closed");
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  scheduleInterval(fn: () => void, ms: number) {
    if (this.closed) throw new Error("Timer registry closed");
    const timer = setInterval(fn, ms);
    this.timers.add(timer);
    return timer;
  }

  cancel(timer: Timer) {
    if (this.timers.delete(timer)) clearTimeout(timer);
  }

  clearAll() {
    for (const timer of this.timers) this.cancel(timer);
  }

  [Symbol.dispose]() {
    this.closed = true;
    this.clearAll();
  }
}

export interface RunOptions {
  signal?: AbortSignal;
  deadlineAtMs?: number;
  timeoutMs?: number;
}

export function timeoutError() {
  return new DOMException("Execution deadline expired", "TimeoutError");
}

export class Deadline implements Disposable {
  readonly signal: AbortSignal;
  readonly deadlineAtMs: number;
  private readonly timers = new TrackedTimerRegistry();
  private readonly controller = new AbortController();

  constructor(options: RunOptions, parent?: RunOptions) {
    this.deadlineAtMs = Math.min(options.deadlineAtMs ?? Infinity, parent?.deadlineAtMs ?? Infinity,
      Date.now() + (options.timeoutMs ?? Infinity));
    if (Number.isNaN(this.deadlineAtMs)) throw new RangeError("Invalid deadline");
    this.signal = AbortSignal.any([this.controller.signal, ...[options.signal, parent?.signal].filter(s => s !== undefined)]);
    const arm = () => {
      const delay = this.deadlineAtMs - Date.now();
      if (delay <= 0) this.controller.abort(timeoutError());
      else if (Number.isFinite(delay)) this.timers.scheduleTimeout(arm, Math.min(delay, 2147483647));
    };
    arm();
  }

  async wait<T>(work: Promise<T>): Promise<T> {
    const stop = Promise.withResolvers<never>();
    const onAbort = () => stop.reject(this.signal.reason);
    this.signal.addEventListener("abort", onAbort, { once: true });
    if (this.signal.aborted) onAbort();
    try {
      const value = await Promise.race([work, stop.promise]);
      this.signal.throwIfAborted();
      if (Date.now() >= this.deadlineAtMs) throw timeoutError();
      return value;
    } finally {
      this.signal.removeEventListener("abort", onAbort);
    }
  }

  [Symbol.dispose]() {
    this.timers[Symbol.dispose]();
    this.controller.abort();
  }
}

export const PLANE_DEPTH = Object.freeze({
  "control-main": 0, "worker-actor": 1, "worker-terminal": 2, "worker-blueprint": 2,
} as const);
export type ExecutionPlane = keyof typeof PLANE_DEPTH;

export class PlaneHierarchyError extends Error {
  override readonly name = "PlaneHierarchyError";
}

export function assertDownwardPlaneCall(callerPlane: ExecutionPlane, targetPlane: ExecutionPlane) {
  if (!(PLANE_DEPTH[callerPlane] < PLANE_DEPTH[targetPlane])) {
    throw new PlaneHierarchyError(`Forbidden plane call ${callerPlane} -> ${targetPlane}`);
  }
}

export function enterWorkerPlane(plane: Exclude<ExecutionPlane, "control-main">) {
  if (Bun.isMainThread || planeState.workerPlane) throw new PlaneHierarchyError("Plane already assigned");
  planeState.workerPlane = plane;
}
export function localPlane(): ExecutionPlane {
  if (Bun.isMainThread) return "control-main";
  if (!planeState.workerPlane) throw new PlaneHierarchyError("Unassigned worker");
  return planeState.workerPlane;
}

// The importing bundle determines the directory. An actor may be executing
// either workers/actor-worker-entry.js or an operation defined in rpe.js.
export function workerAssetUrl(name: string) {
  const here = new URL(".", import.meta.url);
  return new URL(here.pathname.endsWith("/workers/") ? name : "workers/" + name, here);
}

export function workerEntryUrl(role: "actor" | "terminal" | "blueprint") {
  return import.meta.url.endsWith(".ts") ? new URL(`../pools/${role}-worker-entry.ts`, import.meta.url)
    : workerAssetUrl(role + "-worker-entry.js");
}
