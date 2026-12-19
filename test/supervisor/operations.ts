// CORE §1.3. Imported by the real isolates to exercise dispatch, nested calls and hard faults.
import { bytes, int, obj, str } from "@earendil-works/pi-schema";
import { defineAsyncOp, defineSyncOp, TerminalWorkerPool } from "../../src/supervisor";

const limits = { timeoutMs: 3000, maxInputBytes: 1024, memoryBudgetMiB: 32, moduleUrl: import.meta.url };
export const checksum = defineSyncOp({
  name: "snapshot.digest", plane: "worker-terminal", inputSchema: bytes(), maxSyncCpuMs: 50, moduleUrl: import.meta.url,
  fn(ctx, data) {
    return { digest: Bun.hash(data), plane: ctx.plane, main: Bun.isMainThread, active: !ctx.signal.aborted };
  },
});

export const terminal = defineAsyncOp({
  ...limits, name: "terminal", plane: "worker-terminal", inputSchema: obj({ n: int() }),
  async fn(ctx, { n }) {
    if (n === -1) throw { code: "FAULT", message: { cause: "terminal fault" } };
    if (n === -2) await Bun.sleep(5000);
    if (n === -3) return ctx.dispatch(checksum, new Uint8Array());
    if (n === -4) return new TerminalWorkerPool();
    return { value: n * n, plane: ctx.plane, main: Bun.isMainThread, deadlineAtMs: ctx.deadlineAtMs };
  },
});

export const blueprint = defineAsyncOp({
  ...limits, name: "blueprint", plane: "worker-blueprint", inputSchema: str(),
  async fn(ctx, source) {
    if (source === "forbidden") return ctx.dispatch(terminal, { n: 1 });
    return ctx.guard({ blueprintId: "guard", hookOrVerb: "check", seed: 1n, worldClockMs: 23, source });
  },
});

export const actor = defineAsyncOp({
  ...limits, name: "actor", plane: "worker-actor", inputSchema: obj({ n: int() }),
  async fn(ctx, { n }) {
    const result = await ctx.dispatch(terminal, { n });
    return { result, key: ctx.actorKey, main: Bun.isMainThread, deadlineAtMs: ctx.deadlineAtMs };
  },
});

const worldQuery = obj({ connectionUrl: str(), worldId: str() });
export const queryTitle = defineAsyncOp({
  ...limits, name: "world.read", plane: "worker-terminal", inputSchema: worldQuery,
  async fn(ctx, { connectionUrl, worldId }) {
    const { createPostgresPool } = await import("rp-harness");
    const sql = createPostgresPool(connectionUrl, { max: 1 });
    try {
      ctx.signal.throwIfAborted();
      const [row] = await sql`SELECT title FROM rpe_v5.rpe_world WHERE world_id = ${worldId} LIMIT 1`;
      return { title: row?.title, plane: ctx.plane, deadline: ctx.deadlineAtMs };
    } finally {
      await sql.end();
    }
  },
});

export const actorTitle = defineAsyncOp({
  ...limits, name: "actor.world", plane: "worker-actor", inputSchema: worldQuery,
  async fn(ctx, query) {
    return { actor: ctx.actorKey, read: await ctx.dispatch(queryTitle, query) };
  },
});
