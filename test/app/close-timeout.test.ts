// Bounded shutdown in `app.close()`: if an area's `stopping` hook never resolves, `app.close({ stopTimeoutMs })`
// logs a warning naming the area after the timeout and proceeds cleanly to stop the server and close the database.

import { openRpePgPool, PgDb } from "../../src/store/postgres";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Area, route, shape, WritesClosed } from "../../src/app";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { control, newId, pulseFile } from "../../src/app/recovery/runtime";
import { acquire, operationRoot } from "../../src/app/recovery/operation";
import { serveCommand } from "../../src/app/commands/serve";
import { cliIo, type Bed, makeBed } from "./helpers";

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
    await expect(app.db.get("SELECT 1")).rejects.toThrow();
  });

  test("a stop reaches startup before the started hook settles", async () => {
    const io = cliIo();
    const entered = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const serving = serveCommand(bed.paths, bed.config(), io, { version: "fixture", areas: [{
      name: "startup",
      async started(app) {
        app.builds.stopping.addEventListener("abort", () => stopped.resolve(), { once: true });
        entered.resolve();
        await stopped.promise;
      },
    }] });
    await entered.promise;
    io.stop();
    expect(await serving).toBe(0);
    expect(io.outs.some(line => line.includes("listens on"))).toBeFalse();
  });

  test("the foreground deadline ends a stuck startup with live handles and the next writer can open", async () => {
    const file = join(bed.root, "foreground.ts");
    const source = (path: string) => JSON.stringify(new URL("../../src/app/" + path, import.meta.url).pathname);
    await writeFile(file, [
      `import { serveCommand } from ${source("commands/serve.ts")};`,
      `import { configOf, dataPaths } from ${source("config.ts")};`,
      'const stop = Promise.withResolvers<void>();',
      'const io = { now: Date.now, env: process.env, home: process.cwd(), stopped: () => stop.promise, err() {}, out() {} };',
      'const config = configOf({ port: 0, lumiverse: { user: "reader" } }, {}, "fixture");',
      'config.service.stopWaitMs = 100;',
      'const area = { name: "fixture", started() { console.log("started"); stop.resolve(); return new Promise(() => {}); } };',
      'await serveCommand(dataPaths(process.argv[2]), config, io, { version: "fixture", appFile: Bun.main, areas: [area] });',
    ].join("\n"));
    const child = Bun.spawn([process.execPath, file, bed.paths.root], {
      cwd: bed.root, env: { TMPDIR: bed.root }, stdout: "pipe", stderr: "pipe", timeout: bed.config().commandLine.startMs, killSignal: "SIGKILL",
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(out.trim()).toBe("started");
    expect(err).toBe("");
    expect(code).toBe(1);
    expect(child.signalCode).toBeNull();
    const next = await bed.open();
    await next.close();
    expect(next.settled).toBeTrue();
  });

  test("a failed pulse is retried and the returning runtime proves its boot on the owner socket", async () => {
    const prior = process.env.INVOCATION_ID;
    process.env.INVOCATION_ID = newId();
    const data = bed.paths.root;
    try {
      const app = await bed.open();
      await mkdir(pulseFile(data), { recursive: true });
      await app.start();
      await expect(control(data, app.config.commandLine.waitMs, "ready")).rejects.toThrow();
      await rm(pulseFile(data), { recursive: true });
      const pulse = await app.runtime!.returned(app.builds.stopping);
      expect(pulse.sequence).toBeGreaterThanOrEqual(2);
      expect(pulse.invocation).toBe(process.env.INVOCATION_ID);
      app.builds.recoveryActivity(async () => "idle");
      const id = newId();
      const until = Date.now() + app.config.service.managerStopMs;
      const lock = await acquire(data, "recovery");
      try {
        expect(await control(data, app.config.commandLine.waitMs, "hold", id, until)).toMatchObject({ work: "idle" });
        expect(await app.runtime!.outsideStop()).toBeTrue();
        app.builds.admitted();
        expect(await control(data, app.config.commandLine.waitMs, "hold", id, until)).toMatchObject({ work: "unknown" });
        expect(await app.runtime!.outsideStop()).toBeFalse();
      } finally {
        lock.release();
      }
      await writeFile(join(operationRoot(data), "lock.holder"), JSON.stringify({ pid: 1, what: "recovery", since: 1 }));
      await expect(control(data, app.config.commandLine.waitMs, "hold", newId(), until)).rejects.toThrow();
      await app.close();
      expect(app.settled).toBeTrue();
    } finally {
      if (prior === undefined) delete process.env.INVOCATION_ID;
      else process.env.INVOCATION_ID = prior;
    }
  });

  test("all hooks share the budget, even if none settle", async () => {
    const hooks: Area[] = Array.from({ length: 16 }, (_, i) => ({ name: `held-${i}`, stopping: () => new Promise<void>(() => undefined) }));
    const app = await bed.open({ areas: hooks });
    expect(app.config.service.stopWaitMs).toBe(20_000);
    const start = performance.now();
    const closing = app.close({ stopTimeoutMs: 50 });
    expect(app.close()).toBe(closing);
    expect(app.builds.barred).toBeTrue();
    expect(app.builds.withdrawing.aborted).toBeFalse();
    await closing;
    expect(app.builds.withdrawing.aborted).toBeTrue();
    expect(app.builds.writerBarred).toBeTrue();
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

  test("an expired stop refuses late writes and never closes under an in-flight write", async () => {
    const app = await bed.open();
    const held = Promise.withResolvers<void>();
    const began = Promise.withResolvers<void>();
    let attempt = 0;
    const write = app.writes.run(async (db) => {
      attempt += 1;
      began.resolve();
      await held.promise;
      return await db.get("SELECT 1 AS value");
    });
    const failed = write.catch((error: unknown) => error);
    await began.promise;
    await app.close({ stopTimeoutMs: 20 });
    expect(app.settled).toBeFalse();
    expect(await failed).toMatchObject({ message: expect.stringContaining("deadline") });
    expect(bed.logs.some((line) => line.includes("deadline") && line.includes("database"))).toBe(true);
    await expect(app.writes.run(() => undefined)).rejects.toBeInstanceOf(WritesClosed);
    held.resolve();
    await app.writes.settled();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(attempt).toBe(1);
    await expect(app.db.get("SELECT 1")).rejects.toThrow();
  });

  test("an index transaction blocked at the deadline rolls back even if the lock subsequently clears", async () => {
    const app = await bed.open();
    const lockPool = openRpePgPool(app.db.connectionUrl!, { max: 1 });
    const lockDb = new PgDb(lockPool, true);
    const held = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const tx = lockDb.tx(async (t) => {
      await t.exec("LOCK TABLE rpe_fts_messages IN EXCLUSIVE MODE");
      locked.resolve();
      await held.promise;
    });
    try {
      await locked.promise;
      const write = app.index.put("messages", "crew", [{ id: "note", revision: "one", scope: "dock", text: "lamp" }]);
      const failed = write.catch((error: unknown) => error);
      // Let the INSERT actually reach PostgreSQL and block on the exclusive lock before starting close().
      await Bun.sleep(10);
      await app.close({ stopTimeoutMs: 30 });
      expect(bed.logs.some((line) => line.includes("deadline") && line.includes("index"))).toBe(true);
      held.resolve();
      await tx;
      expect(app.settled).toBeFalse();
      expect(await failed).toMatchObject({ message: expect.stringContaining("deadline") });
      await app.index.close();
      expect(await lockDb.get("SELECT count(*)::int AS n FROM rpe_fts_messages")).toEqual({ n: 0 });
    } finally {
      held.resolve();
      await tx.catch(() => {});
      await lockDb.close();
    }
  });

  test("a stopping hook blocked by another database writer fails promptly at the deadline without committing", async () => {
    const held = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const area: Area = { name: "harbour", stopping: async (app) => {
      await app.writes.run(async (db) => {
        await db.run("INSERT INTO late_entry (boat) VALUES ('kestrel')");
      });
    } };
    const app = await bed.open({ areas: [{ name: "schema", tables: [{ area: "build", migrations: [{ version: 1, pgSql: "CREATE TABLE late_entry (boat TEXT)" }] }] }, area] });
    const lockPool = openRpePgPool(app.db.connectionUrl!, { max: 1 });
    const lockDb = new PgDb(lockPool, true);
    const tx = lockDb.tx(async (t) => {
      await t.exec("LOCK TABLE late_entry IN EXCLUSIVE MODE");
      locked.resolve();
      await held.promise;
    });
    try {
      await locked.promise;
      const start = performance.now();
      await app.close({ stopTimeoutMs: 50 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(bed.logs.some((line) => line.includes("deadline"))).toBe(true);
      held.resolve();
      await tx;
      expect(await lockDb.get("SELECT count(*)::int AS n FROM late_entry")).toEqual({ n: 0 });
    } finally {
      held.resolve();
      await tx.catch(() => {});
      await lockDb.close();
    }
  });
});
