// Linux generation handle. Open before the last independent recheck of
// manager, process and heartbeat. A dead process cannot transfer this handle
// to another invocation or a recycled PID. No numeric kill fallback.
import { constants } from "node:os";
import { closeSync, readFileSync, realpathSync } from "node:fs";
import { requireFact, safePath } from "./unit";

export async function pinProcess(pid: number) {
  requireFact(process.platform === "linux" && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
  const { dlopen } = await import("bun:ffi");
  // Resolve the process's own loaded libc, never a path from a caller or
  // the library search environment. Unsupported platforms refuse interrupt.
  const files = new Set(readFileSync("/proc/self/maps", "utf8").split("\n")
    .map(line => line.match(/\s(\/[^\s]+\/libc\.so\.6)$/)?.[1]).filter((file): file is string => !!file));
  const [file] = files;
  requireFact(files.size === 1 && file);
  const path = realpathSync(file);
  safePath(path, 0);
  const lib = dlopen(path, {
    pidfd_open: { args: ["i32", "u32"], returns: "i32" },
    pidfd_send_signal: { args: ["i32", "i32", "ptr", "u32"], returns: "i32" },
  });
  const fd = lib.symbols.pidfd_open(pid, 0);
  if (fd < 0) {
    lib.close();
    throw new Error("Cannot pin the managed runtime.");
  }
  return {
    interrupt: () => lib.symbols.pidfd_send_signal(fd, constants.signals.SIGKILL, null, 0) === 0,
    close() { try { closeSync(fd); } finally { lib.close(); } },
  };
}
