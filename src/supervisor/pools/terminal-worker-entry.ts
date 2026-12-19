// CORE §1.3. Only trusted registered kernel modules run in this terminal isolate.
import { startWorkerPlane } from "../planes";
import { serveIsolate } from "./terminal-pool";

const supervisor = startWorkerPlane("worker-terminal");
serveIsolate((op, input, deadlineAtMs) => supervisor.receive(op, input, { deadlineAtMs }));
