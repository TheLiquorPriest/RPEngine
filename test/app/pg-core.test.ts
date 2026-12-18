import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DEFAULTS, dataPaths, openApp, STORAGE_STATUS_PATH } from "../../src/app";
import { asCommand, setSwitch } from "../../src/app/switches";
import { openTestPgDb, type TestPgDatabase } from "../helpers/pg-test";

describe("RPE app core on PostgreSQL (W2)", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  test("openApp boots cleanly on PostgreSQL, serves /api/v1/status/storage, enforces switch guard trigger, and runs TSVECTOR GIN IndexFile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rpe-app-pg-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const pg: TestPgDatabase = await openTestPgDb();
    cleanups.push(() => pg.close());

    const paths = dataPaths(dir);
    const config = {
      ...CONFIG_DEFAULTS,
      port: 0,
      lumiverse: { ...CONFIG_DEFAULTS.lumiverse, url: "http://127.0.0.1:7890", user: "u1" },
    };
    const app = await openApp({ paths, config, version: "4.1.1.3.00", postgres: pg.handle, ui: null });
    cleanups.push(() => app.close());

    const server = await app.start();
    const { token } = await app.auth.mintPageToken("u1", "extension");

    // 1. GET /api/v1/status/storage returns live PostgreSQL metadata.
    const res = await fetch(`${server.url}${STORAGE_STATUS_PATH}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const storage = (await res.json()) as { mode: string; status: string; database: string; imports: unknown[] };
    expect(storage.mode).toBe(pg.handle.mode);
    expect(storage.status).toBe("healthy");
    expect(storage.database).toBe(pg.database);
    expect(Array.isArray(storage.imports)).toBe(true);

    // 2. Switches trigger allows inserting 'waiting', blocks direct UPDATE, and permits asCommand().
    const st = await app.switches.state("u1", { name: "build-hook", kind: "hook", target: "echo hi" });
    expect(st).toBe("waiting");
    await expect(
      app.db.run('UPDATE "switch" SET state = \'on\' WHERE "user" = $1 AND name = $2', ["u1", "build-hook"]),
    ).rejects.toThrow(/command line/i);
    const flipped = await app.writes.run((tx) => asCommand(tx, (inner) => setSwitch(inner, "u1", "build-hook", "on", Date.now())));
    expect(flipped?.state).toBe("on");
    expect(await app.switches.state("u1", { name: "build-hook", kind: "hook", target: "echo hi" })).toBe("on");

    // 3. IndexFile uses native PostgreSQL TSVECTOR + GIN and dynamic TableDef tables with 0 worker threads.
    expect(app.index.threads).toBe(0);
    const put1 = await app.index.put("messages", "u1", [
      { id: "m1", revision: "r1", scope: "chat-1", text: "The harbor lantern burns bright tonight" },
      { id: "m2", revision: "r1", scope: "chat-1", text: "Quiet waves against the pier" },
    ]);
    expect(put1.written).toBe(2);
    // Unchanged revision is skipped.
    const putDup = await app.index.put("messages", "u1", [
      { id: "m1", revision: "r1", scope: "chat-1", text: "The harbor lantern burns bright tonight" },
    ]);
    expect(putDup.written).toBe(0);

    const hits = await app.index.search("messages", "u1", "harbor lantern", { scope: "chat-1", limit: 10 });
    expect(hits.map((h) => h.id)).toEqual(["m1"]);

    const prefixHits = await app.index.search("messages", "u1", "lant", { scope: "chat-1", limit: 10, prefix: true });
    expect(prefixHits.map((h) => h.id)).toEqual(["m1"]);

    const tbl = { name: "vec_demo", columns: { dim: "integer", weight: "real", vec: "blob" } as const };
    expect(await app.index.table(tbl)).toEqual({ made: true });
    expect(await app.index.table(tbl)).toEqual({ made: false });
    await app.index.putRows(tbl, "u1", [
      { id: "v1", revision: "r1", scope: "chat-1", values: { dim: 3, weight: 0.75, vec: new Uint8Array([1, 2, 3]) } },
    ]);
    const rows = await app.index.rows(tbl, "u1", "chat-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.values.dim).toBe(3);
    expect(rows[0]?.values.weight).toBeCloseTo(0.75);
    expect(Array.from(rows[0]?.values.vec as Uint8Array)).toEqual([1, 2, 3]);
  }, 20_000);
});
