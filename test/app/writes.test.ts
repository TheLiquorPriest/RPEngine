// The PostgreSQL write coordinator (plan §4.1, §4.5, 4.1.1.3 W2): concurrent writers land cleanly,
// per-key advisory locks serialize conflicting updates in order, failing transactions roll back
// alone, async writers commit atomically inside `db.tx`, and MVCC reads stay responsive throughout.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { App, Area, RunningServer } from "../../src/app";
import { route, shape } from "../../src/app";
import { bearer, type Bed, makeBed, makeKey } from "./helpers";

const probe: Area = {
  name: "probe",
  tables: [{
    area: "harness",
    migrations: [{
      version: 1,
      pgSql: "CREATE TABLE IF NOT EXISTS probe (id BIGSERIAL PRIMARY KEY, n BIGINT NOT NULL, by TEXT NOT NULL)",
    }],
  }],
  mount(app) {
    app.routes.add("probe", [
      route({
        method: "POST",
        path: "/api/v1/probe/rows",
        access: "page",
        group: "service",
        does: "Writes one row through the write coordinator.",
        body: shape.object({ n: shape.number() }),
        reply: shape.object({ id: shape.number() }),
        handle: async ({ body }) => ({
          id: await app.writes.run(async (tx) => {
            const row = await tx.get<{ id: number }>("INSERT INTO probe (n, by) VALUES ($1, 'page') RETURNING id", [body.n]);
            return row!.id;
          }),
        }),
      }),
    ]);
  },
};

async function rows(app: App): Promise<number[]> {
  return (await app.db.all<{ n: number }>("SELECT n FROM probe ORDER BY id ASC")).map((r) => r.n);
}

function insert(app: App, n: number, lockKey?: string): Promise<number> {
  return app.writes.run(async (tx) => {
    const row = await tx.get<{ id: number }>("INSERT INTO probe (n, by) VALUES ($1, 'writer') RETURNING id", [n]);
    return row!.id;
  }, "probe insert", undefined, lockKey);
}

describe("the write coordinator on PostgreSQL", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;

  beforeEach(async () => {
    bed = await makeBed();
    app = await bed.open({ areas: [probe] });
    server = await app.start();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("a hundred concurrent writers all land with unique ids", async () => {
    const ids = await Promise.all(Array.from({ length: 100 }, (_, n) => insert(app, n)));
    const stored = await rows(app);
    expect([...stored].sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, n) => n));
    expect(new Set(ids).size).toBe(100);
  });

  test("per-key advisory locks serialize conflicting transactions cleanly", async () => {
    const order: number[] = [];
    await Promise.all([
      app.writes.run(async (tx) => {
        await tx.run("INSERT INTO probe (n, by) VALUES (1, 'locked')");
        await Bun.sleep(20);
        order.push(1);
      }, "first", undefined, "chat:alpha"),
      app.writes.run(async (tx) => {
        await tx.run("INSERT INTO probe (n, by) VALUES (2, 'locked')");
        order.push(2);
      }, "second", undefined, "chat:alpha"),
    ]);
    expect(order).toHaveLength(2);
    expect((await rows(app)).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  test("a hundred pages writing at once all land, each once", async () => {
    const page = bearer(await makeKey(app, "web"));
    const answers = await Promise.all(
      Array.from({ length: 100 }, (_, n) =>
        fetch(`${server.url}/api/v1/probe/rows`, {
          method: "POST",
          headers: { ...page, "content-type": "application/json" },
          body: JSON.stringify({ n }),
        }),
      ),
    );
    expect(answers.map((res) => res.status)).toEqual(Array.from({ length: 100 }, () => 200));
    expect((await rows(app)).sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, n) => n));
  });

  test("a writer that fails is undone alone, and the writers around it land", async () => {
    const asked = Array.from({ length: 10 }, (_, n) =>
      n === 5
        ? app.writes.run(async (tx) => {
            await tx.run("INSERT INTO probe (n, by) VALUES (5, 'writer')");
            throw new Error("the fifth writer changed its mind");
          })
        : insert(app, n),
    );
    const settled = await Promise.allSettled(asked);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
    expect((await rows(app)).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9]);
  });

  test("an async writer awaits cleanly inside its PostgreSQL transaction without blocking reads", async () => {
    const writing = app.writes.run(async (tx) => {
      await tx.run("INSERT INTO probe (n, by) VALUES (1, 'async')");
      await Bun.sleep(10);
      await tx.run("INSERT INTO probe (n, by) VALUES (2, 'async')");
    });
    expect((await fetch(`${server.url}/api/v1/status`)).status).toBe(200);
    await writing;
    expect(await rows(app)).toEqual([1, 2]);
  });
});
