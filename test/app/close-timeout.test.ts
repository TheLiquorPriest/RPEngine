// Bounded shutdown in `app.close()`: if an area's `stopping` hook never resolves, `app.close({ stopTimeoutMs })`
// logs a warning naming the area after the timeout and proceeds cleanly to stop the server and close the database.

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Area, route, shape, WritesClosed } from "../../src/app";
import { FoldAway } from "../../src/store/away";
import { type Bed, makeBed } from "./helpers";

describe("app.close() bounded stopping hook timeout", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("proceeds promptly to stop the server and close the db when an area's stopping hook never resolves", async () => {
    const seen: string[] = [];
    const first: Area = {
      name: "first-clean",
      stopping() {
        seen.push("first-clean");
      },
    };
    const hung: Area = {
      name: "hung-area",
      stopping() {
        seen.push("hung-area");
        return new Promise<void>(() => undefined);
      },
    };
    const app = await bed.open({ areas: [first, hung] });
    const { url } = await app.start();
    expect((await fetch(`${url}/api/v1/status`)).status).toBe(200);

    const startedAt = Date.now();
    await app.close({ stopTimeoutMs: 50 });
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(2_000);
    // Reverse order: `hung-area` timed out after 50 ms, then `first-clean` still ran!
    expect(seen).toEqual(["hung-area", "first-clean"]);
    // Warning logged naming the hung area.
    expect(bed.logs.some((line) => line.includes("warn") && line.includes('"area":"hung-area"'))).toBe(true);
    // Server stopped and database closed cleanly.
    expect(app.listening()).toBeNull();
    await expect(fetch(`${url}/api/v1/status`)).rejects.toThrow();
    expect(() => app.db.query("SELECT 1").get()).toThrow();
  });

  test("all hooks share the budget, even if none settle", async () => {
    const hooks: Area[] = Array.from({ length: 16 }, (_, i) => ({ name: `held-${i}`, stopping: () => new Promise<void>(() => undefined) }));
    const app = await bed.open({ areas: hooks });
    expect(app.config.service.stopWaitMs).toBe(20_000);
    const start = performance.now();
    const closing = app.close({ stopTimeoutMs: 50 });
    expect(app.close()).toBe(closing);
    await closing;
    expect(performance.now() - start).toBeLessThan(600);
    expect(bed.logs.filter((line) => line.includes('"phase":"stopping"'))).toHaveLength(hooks.length);
  });

  test("new presses and a press awaiting preparation reach neither chat admission nor the handler after close begins", async () => {
    const preparing = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const seen: string[] = [];
    const app = await bed.open({ areas: [{
      name: "harbour",
      fills: {
        chatReady: async () => { seen.push("ready"); preparing.resolve(); await ready.promise; },
        chatNamed: async () => { seen.push("named"); },
      },
      stopping: () => release.promise,
    }] });
    app.routes.add("harbour", [route({
      method: "POST", path: "/api/v1/chats/:chat/dock", access: "public", group: "service",
      does: "Moor a boat.", reply: shape.nothing(), handle: () => { seen.push("handler"); },
    })]);
    const { url } = await app.start();
    const press = () => fetch(`${url}/api/v1/chats/river/dock`, { method: "POST" });
    const held = press();
    await preparing.promise;
    const closing = app.close();
    try {
      expect((await press()).status).toBe(503);
      expect((await fetch(`${url}/api/v1/status`)).status).toBe(200);
      ready.resolve();
      expect((await held).status).toBe(503);
      expect(seen).toEqual(["ready"]);
    } finally {
      ready.resolve();
      release.resolve();
      await closing;
    }
  });

  test("a handler already answered by id can finish a write before the database closes", async () => {
    const app = await bed.open();
    const held = Promise.withResolvers<void>();
    let written = false;
    app.routes.add("harbour", [route({
      method: "POST", path: "/api/v1/dock", access: "public", group: "service", long: true,
      does: "Moor a boat.", reply: shape.nothing(), handle: async () => {
        await held.promise;
        await app.writes.run((db) => db.run("CREATE TABLE dock (boat TEXT)"));
        written = true;
      },
    })]);
    const server = await app.start();
    expect((await fetch(`${server.url}/api/v1/dock`, { method: "POST" })).status).toBe(202);
    expect(await app.builds.busy()).toBeGreaterThan(0);
    const closing = app.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    held.resolve();
    await closing;
    expect(written).toBe(true);
    expect(bed.logs.some((line) => line.includes("deadline"))).toBe(false);
  });

  test("a detached handler that reaches the deadline receives the stop signal before any late write", async () => {
    const app = await bed.open();
    const late = Promise.withResolvers<unknown>();
    app.routes.add("harbour", [route({
      method: "POST", path: "/api/v1/wait", access: "public", group: "service", long: true,
      does: "Wait for a boat.", reply: shape.nothing(), handle: async ({ signal }) => {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        late.resolve(await app.writes.run(() => "written").catch((error: unknown) => error));
      },
    })]);
    const server = await app.start();
    expect((await fetch(`${server.url}/api/v1/wait`, { method: "POST" })).status).toBe(202);
    await app.close({ stopTimeoutMs: 30 });
    expect(await late.promise).toBeInstanceOf(WritesClosed);
    await server.drained();
    expect(bed.logs.some((line) => line.includes("deadline") && line.includes("requests"))).toBe(true);
  });

  test("an expired stop refuses late writes and never closes under a fold held outside its transaction", async () => {
    const app = await bed.open();
    const held = Promise.withResolvers<void>();
    const began = Promise.withResolvers<void>();
    let attempt = 0;
    const write = app.writes.run((db) => {
      if (++attempt === 1) throw new FoldAway({ user: "crew", node: "dock" }, null, { awayFor: () => { began.resolve(); return held.promise; } });
      return db.query("SELECT 1 AS value").get();
    });
    const failed = write.catch((error: unknown) => error);
    await began.promise;
    await app.close({ stopTimeoutMs: 20 });
    expect(await failed).toMatchObject({ message: expect.stringContaining("deadline") });
    expect(bed.logs.some((line) => line.includes("deadline") && line.includes("database"))).toBe(true);
    await expect(app.writes.run(() => undefined)).rejects.toBeInstanceOf(WritesClosed);
    held.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(attempt).toBe(1);
    expect(() => app.db.query("SELECT 1").get()).toThrow();
  });

  test("an index transaction blocked at the deadline rolls back even if the lock subsequently clears", async () => {
    const app = await bed.open();
    const lock = new Database(app.paths.index);
    try {
      lock.run("BEGIN IMMEDIATE");
      const write = app.index.put("messages", "crew", [{ id: "note", revision: "one", scope: "dock", text: "lamp" }]);
      const failed = write.catch((error: unknown) => error);
      await app.close({ stopTimeoutMs: 30 });
      expect(bed.logs.some((line) => line.includes("deadline") && line.includes("index"))).toBe(true);
      lock.run("COMMIT");
      expect(await failed).toMatchObject({ message: expect.stringContaining("deadline") });
      await app.index.close();
      expect(lock.query("SELECT count(*) AS n FROM messages_key").get()).toEqual({ n: 0 });
    } finally {
      lock.close();
    }
  });

  test("a stopping hook blocked by another database writer cannot spend the full database busy timeout", async () => {
    const area: Area = { name: "harbour", stopping: async (app) => {
      await app.writes.run((db) => db.run("CREATE TABLE late_entry (boat TEXT)"));
    } };
    const app = await bed.open({ areas: [area] });
    const lock = new Database(app.paths.database);
    try {
      lock.run("BEGIN IMMEDIATE");
      const start = performance.now();
      await app.close({ stopTimeoutMs: 50 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(bed.logs.some((line) => line.includes("error") && line.includes("locked"))).toBe(true);
      lock.run("COMMIT");
      expect(lock.query("SELECT name FROM sqlite_master WHERE name = 'late_entry'").get()).toBeNull();
    } finally {
      lock.close();
    }
  });
});
