// CORE §§1.3, 9.1. One fresh, metered guest per call on a prewarmed worker.
import { workerEntryUrl, type RunOptions } from "../ipc";
import { BlueprintFault, type BlueprintCall } from "./sandbox";
import { IsolatePool, type TerminalPoolOptions } from "./terminal-pool";

export class BlueprintWorkerPool extends IsolatePool {
  constructor(options: TerminalPoolOptions = {}) {
    super("worker-blueprint", workerEntryUrl("blueprint"), options);
  }

  async execute(call: BlueprintCall, options: RunOptions = {}) {
    try {
      const timeoutMs=Math.min(options.timeoutMs ?? 2500,call.timeoutMs ?? 2500,2500);
      return await this.run({ name: "blueprint.invoke" }, call, { ...options,timeoutMs });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw new BlueprintFault(call, "timeout");
      throw error;
    }
  }
}
