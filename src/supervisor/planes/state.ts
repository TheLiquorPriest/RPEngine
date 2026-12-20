// CORE §1.3. A Bun isolate can load the worker entry and the operation's module
// as independent bundles. Share identity within that isolate, never across IPC.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ExecutionPlane } from "../ipc";
import type { ExecCtxBase } from "./index";

const key = Symbol.for("rpe.v5.supervisor.state");
export const planeBrand = Symbol.for("rpe.v5.supervisor.plane");

interface PlaneState {
  readonly brand: typeof planeBrand;
  readonly validators: WeakMap<object, (input: unknown) => boolean>;
  readonly minted: WeakSet<object>;
  readonly active: AsyncLocalStorage<ExecCtxBase<ExecutionPlane>>;
  workerPlane?: Exclude<ExecutionPlane, "control-main">;
}

// No operation payloads, sessions or pool leases are kept in the registry.
const thread: typeof globalThis & { [key]?: PlaneState } = globalThis;
export const planeState: PlaneState = thread[key] ??= {
  brand: planeBrand, validators: new WeakMap(), minted: new WeakSet(), active: new AsyncLocalStorage(),
};
