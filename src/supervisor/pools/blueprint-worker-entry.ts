// CORE §§1.3, 9.1. Never treat guest source as a host module.
import { startWorkerPlane } from "../planes";
import { serveIsolate } from "./terminal-pool";
import { InlineCodemodeSandbox, type BlueprintCall } from "./sandbox";

const arena = await InlineCodemodeSandbox.create("blueprint");
const supervisor = startWorkerPlane("worker-blueprint", arena);
serveIsolate(async (op, input, deadlineAtMs) => {
  if (op.moduleUrl) return supervisor.receive(op, input, { deadlineAtMs });
  if (op.name !== "blueprint.invoke") throw new Error("Unknown blueprint operation");
  return arena.execute(input as BlueprintCall);
});
