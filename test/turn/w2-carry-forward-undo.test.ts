// PLAN §§1,3. Boot the production areas over invented user data and a local provider.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { connectRphDaemon } from "rp-harness/client";
import { HostGuidanceContract, HostToolsContract } from "rp-harness/contracts";
import { lineLog, openApp } from "../../src/app";
import { configOf, dataPaths } from "../../src/app/config";
import { compose } from "../../src/app/compose";
import { resolveConnectionSecret, modelsApi } from "../../src/turn/rph/models-api";
import { definitionsApi } from "../../src/turn/rph/definitions-api";

import { createRphModels, openLegacyReader } from "rp-harness";
import { createRegistry, defineDocFamily, Harness, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const user = "owner", chat = "sea", scope = { user, chat, session: "none" };
async function boot(root: string) {
  const made = compose({ fetch: async () => Response.json({}), open: (() => ({ send() {}, close() {} })) as never, sleep: async () => {} });
  const app = await openApp({ paths: dataPaths(root), version: "test", areas: made.areas, ui: null,
    config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user } }, {}, "w2-test"), log: lineLog(() => {}) });
  const server = await app.start();
  const token = (await app.auth.makeKey("web")).key;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const http = (path: string, method = "GET", body?: unknown) => fetch(server.loopback + "/api/v1/" + path, {
    method, headers, body: JSON.stringify(body),
  });
  const turns = made.turns()!, service = made.rph()!, store = turns.store.user(user);
  if (!store.chat(chat)) {
    await app.writes.run(() => store.createChat({ id: chat }));
    await turns.chats.place(user, chat, { character: null, chat: { name: "Sea" } });
  }
  return { app, server, turns, service, store, http, token, close: async () => { await server.stop(); await app.close(); } };
}

const temp = () => mkdtempSync(join(tmpdir(), "rpe-w2-"));
const cleanup = (path: string) => rmSync(path, { recursive: true, force: true });
const args = { operations: [{ op: "pass_time", minutes: 30, source: { from: "improvised" } }] };
test("scoped model documents, mounted definitions and host tool receipts", async () => {
  const root = temp();
  const folder = join(dataPaths(root).files, ".agents", "assistant");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "config.yml"), "effort: low\n");
  const { app, turns, service, store, http, close } = await boot(root);
  try {
    const api = modelsApi(app), secret = "invented-local-key";
    const c = await api.save(user, { name: "Local", provider: "deepseek", model: "deepseek-v4-flash", auth: "key", headers: { "X-Test": secret } }, secret);
    await api.setDefault(user, c.id);
    expect((await api.list(user)).default).toBe(c.id);
    expect(await resolveConnectionSecret(app, c.provider, c.model!)).toMatchObject({ apiKey: secret, headers: { "X-Test": secret } });
    expect(readFileSync(app.paths.globalConfig, "utf8")).not.toContain(secret);
    expect(JSON.parse(readFileSync(app.paths.secrets, "utf8")).parts.models[user].keys[c.id]).toBe(secret);
    expect(await (await http("connections")).text()).not.toContain(secret);
    const connection = { name: "Second", provider: c.provider, model: c.model, auth: "key" };
    const saved = await http("connections", "POST", { connection, key: secret });
    expect(saved.status).toBe(200);
    const path = "connections/" + (await saved.json()).id;
    const updated = await http(path, "PUT", { connection: { ...connection, name: "Updated" } });
    expect(await updated.json()).toMatchObject({ name: "Updated", key: { set: true } });
    for (const method of ["POST", "PUT"]) expect((await http(path + "/default", method)).ok).toBe(true);
    for (const answer of [await http(path + "/models"), await http("connections/models", "POST", { provider: c.provider })]) {
      expect(answer.status).toBe(200);
      expect((await answer.json()).models.length).toBeGreaterThan(0);
    }
    expect((await http(path, "DELETE")).ok).toBe(true);
    const doc = await app.models.loadConnections({ user }) as { v: number; default: string; connections: { baseUrl?: string }[] };
    doc.connections[0]!.baseUrl = "https://changed.invalid/";
    await app.models.saveConnections({ user }, doc);
    expect((await api.get(user, c.id))?.key?.waiting).toBe(true);
    expect(await resolveConnectionSecret(app, c.provider, c.model!)).toBeNull();
    await api.remove(user, c.id);
    expect((await api.list(user)).connections).toHaveLength(0);
    const guidance = await service.daemon.hostInstance.get(HostGuidanceContract, {}, ctx);
    try {
      expect((await guidance.roots({ sessionId: "none" }, ctx)).shipped).toBe(join(app.paths.files, "defaults"));
    } finally { guidance.release(); }
    const { definitions, rules } = definitionsApi(app, turns.env);
    expect((await definitions.list(scope)).length).toBeGreaterThan(1);
    expect((await definitions.get(scope, "assistant"))?.description).toBeTruthy();
    expect((await definitions.get(scope, "assistant"))?.effort).toBe("low");
    expect((await definitions.skills(scope)).length).toBeGreaterThan(0);
    expect((await definitions.workflows(scope)).length).toBeGreaterThan(0);
    expect((await rules.list(scope)).length).toBeGreaterThan(0);
    for (const route of ["agents", "agents/assistant/detail", "agents/assistant/tools", "agents/skills", "agents/workflows", "rules", "rules/facts"]) {
      const res = await http(route);
      expect(res.status, route + " " + (res.ok ? "" : await res.text())).toBe(200);
      if (res.ok) await res.arrayBuffer();
    }
    const tools = await service.daemon.hostInstance.get(HostToolsContract, {}, ctx);
    try {
      const { id } = await service.daemon.catalog.createSession({ kind: "assistant", scope: { user, chat } });
      const defs = await tools.definitions({ sessionId: id }, ctx);
      expect(defs.length).toBeGreaterThanOrEqual(70);
      const before = store.headFor(chat, null).state.world.clock;
      const result = await tools.invoke({ sessionId: id, conversationId: 1, actorId: "lead", callId: "first", tool: "world_apply", args }, ctx);
      console.log("registered host tools", defs.length);
      expect(result.receipt).toBeTruthy();
      const [change] = result.receipt!.changes as number[];
      expect(store.headFor(chat, null).state.world.clock).toBe(before + 30);
      expect((await http("rph/changes/" + change)).status).toBe(200);
      for (const alreadyUndone of [false, true]) {
        const response = await http("rph/changes/" + change + "/undo", "POST");
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ alreadyUndone, undone: alreadyUndone ? [] : [change] });
      }
      expect(store.headFor(chat, null).state.world.clock).toBe(before);
      expect((await http("rph/changes/999999")).status).toBe(404);
      const job = { id: "older", scope: { user, session: "old-job", chat }, state: "done" };
      const ids = await app.writes.run(db => {
        db.run("INSERT INTO job(user,id,chat,started,state,value) VALUES(?,?,?,?,?,?)", [user, job.id, chat, 1, job.state, JSON.stringify(job)]);
        db.run("INSERT INTO own_job(user,session,job,gate,started) VALUES(?,?,?,?,?)", [user, job.scope.session, job.id, 1, 1]);
        return [1, 2].map(n => {
          const { changes } = store.record(store.writeTarget({ chat }), [
            { lane: "engine", op: "clock", value: { type: "clock", minutes: 15, cause: "advance" } },
          ]);
          const change = changes[0]!.id;
          db.run("INSERT INTO talk_change(user,talk,change,tool,call,at,invocation,target) VALUES(?,?,?,?,?,?,?,?)",
            [user, job.scope.session, change, "world_apply", String(n), 1, "legacy-" + n, chat]);
          return change;
        });
      });
      expect((await http("jobs/older/changes/" + ids[1] + "/undo", "POST")).status).toBe(200);
      expect(store.headFor(chat, null).state.world.clock).toBe(before + 15);
      expect((await http("jobs/older/undo", "POST")).status).toBe(200);
      expect(store.headFor(chat, null).state.world.clock).toBe(before);
    } finally { tools.release(); }
  } finally { await close(); cleanup(root); }
}, 30_000);

async function until(condition: () => Promise<boolean> | boolean, timeout = 8000) {
  const end = performance.now() + timeout;
  while (!(await condition())) {
    if (performance.now() > end) throw new Error("Worker did not reach the expected state.");
    await Bun.sleep(20);
  }
}

test("a Pi worker commits direct and code mode receipts over Chord and recovers under status traffic", async () => {
  const root = temp(), { app, service, server, http, token, close } = await boot(root);
  let calls = 0;
  const fake = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const index = calls++;
    await request.text();
    const tool = index === 0 ? { name: "world_apply", arguments: JSON.stringify(args) }
      : { name: "codemode", arguments: JSON.stringify({ code: "return await tools.world_apply(" + JSON.stringify(args) + ");" }) };
    const delta = index < 2 ? { tool_calls: [{ index: 0, id: "call-" + index, type: "function", function: tool }] } : { content: "Complete." };
    const chunk = (data: object, finish_reason: string | null) => "data: " + JSON.stringify({
      id: "local-" + index, object: "chat.completion.chunk", model: "deepseek-flash", created: 1,
      choices: [{ index: 0, delta: data, finish_reason }],
    }) + "\n\n";
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, index < 2 ? "tool_calls" : "stop") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } });
  } });
  const catalog = await connectRphDaemon({ url: server.loopback.replace(/^http/, "ws") + "/chord",
    subprotocols: ["rpe.chord", "rpe.token." + token], reconnect: false });
  try {
    const model = { provider: "deepseek", modelId: "deepseek-flash" };
    const saved = await modelsApi(app).save(user, { provider: model.provider, model: model.modelId, name: "Local",
      auth: "key", baseUrl: fake.url.origin + "/v1" }, "local-secret-invented");
    const { id } = await catalog.createSession({ kind: "assistant", scope: { user, chat } });
    const session = await catalog.openSession(id);
    try {
      const { pid } = await session.ping({});
      await session.configure({ model });
      await session.submit({ text: "Advance the clock twice." });
      const results = async () => (await session.entries({ limit: 40 })).items.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
      await until(async () => (await results()).length >= 2);
      const entries = await results();
      expect(entries.find(m => m.toolName === "world_apply")?.details).toMatchObject({ receipt: { changes: [1] } });
      expect(entries.find(m => m.toolName === "codemode")?.details).toMatchObject({ receipts: [{ changes: [2] }] });
      expect(app.db.query("select change from talk_change where user=? and talk=? order by change").all(user, id)).toEqual([{ change: 1 }, { change: 2 }]);
      const times: number[] = [];
      async function storm() {
        for (let n = 0; n < 250; n++) {
          const start = performance.now();
          const status = await http("status");
          await status.arrayBuffer();
          times.push(performance.now() - start);
          expect(status.status).toBe(200);
        }
      }
      const traffic = Promise.all([storm(), storm()]);
      expect(pid).toBeGreaterThan(1);
      process.kill(pid, "SIGKILL");
      await traffic;
      await until(() => service.daemon.status().workers[id]?.status === "failed");
      await catalog.retryWorker({ id });
      await until(async () => (await session.ping({})).pid !== pid);
      const p99 = times.sort((a, b) => a - b)[Math.ceil(times.length * 0.99) - 1]!;
      console.log("status p99 (ms)", p99);
      expect(p99).toBeLessThan(5);
      expect((await results()).length).toBe(2);
      const dbPath = (await service.daemon.catalog.location(id)).dbPath;
      for (const path of [dbPath, dbPath + "-wal"]) if (existsSync(path)) expect(readFileSync(path).includes("local-secret-invented")).toBe(false);
      expect(await (await http("rph/changes/2/undo", "POST")).json()).toMatchObject({ undone: [2] });
      expect(await (await http("connections/" + saved.id + "/test", "POST")).json()).toMatchObject({ ok: true });
    } finally { await session.close(); }
  } finally { await catalog.close(); await fake.stop(true); await close(); cleanup(root); }
}, 30_000);

async function seed(path: string, key: string) {
  mkdirSync(dirname(path), { recursive: true });
  const keys = defineDocFamily<{ id: number }, number>({ kind: "rph.key", version: 1, scope: "session",
    family: true, initial: id => ({ id }), checkpointWhen: () => true });
  const harness = await Harness.open(await openNodeSqliteStorage(path), { models: createRphModels(), registry: createRegistry() }, ctx);
  const root = await harness.root(ctx, {});
  await harness.commit(async tx => {
    await tx.doc(keys, key, root.id);
    await root.admit(tx, { type: "input", content: "Earlier message", requestId: "old" });
  }, ctx);
  const task = (await harness.snapshot(LiveDoc, root.id, ctx))!.run!.taskId;
  await harness.close(ctx);
  const storage = await openNodeSqliteStorage(path);
  const record = (await storage.task(task, ctx))!;
  const checkpoint = { phase: "prepare", attempt: 1, gated: true, retryNow: true };
  await storage.commit([[{ type: "task", value: { ...record, version: 4, state: { status: "sleeping", checkpoint, until: Date.now() + 60000 } } }]], () => {}, ctx);
  await storage.close(ctx);
}

async function version(path: string) {
  const db = await openLegacyReader(path);
  try {
    const row = await db.get<{ record: string }>("SELECT record FROM tasks WHERE kind='pi.generation'");
    return JSON.parse(row!.record).version;
  } finally { await db.close(); }
}

test("startup carries each historical identity once, preserves backups and reverses earlier changes", async () => {
  const root = temp();
  try {
    const initial = await boot(root);
    const folders = initial.turns.chats.folders(user, chat)!;
    const base = join(initial.app.paths.files, "chats", folders.character, folders.chat);
    const paths = [join(base, "rph.sqlite"), join(initial.app.paths.files, "jobs/sessions/task/rph.sqlite"),
      join(base, "sessions/st-keeper/rph.sqlite")];
    const old = initial.store.headFor(chat, null).state.world.clock;
    const id = await initial.app.writes.run(db => {
      db.run("INSERT INTO talk (user,id,chat,opened) VALUES(?,?,?,?)", [user, "thread", chat, 1]);
      const summary = { id: "task", scope: { user, session: "task" }, state: "done" };
      db.run("INSERT INTO job(user,id,chat,started,state,value) VALUES(?,?,?,?,?,?)", [user, "task", "", 2, "done", JSON.stringify(summary)]);
      const recorded = initial.store.record(initial.store.writeTarget({ chat, turn: null, job: null }),
        [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 15, cause: "advance" }, by: "assistant" }]);
      const change = recorded.changes[0]!.id;
      db.run("INSERT INTO talk_change(user,talk,change,tool,call,at) VALUES(?,?,?,?,?,?)", [user, "thread", change, "world_apply", "before", 1]);
      return change;
    });
    await initial.close();
    const keys = ["talk:thread:assistant", "job:task", "standing:keeper"];
    for (const [i, path] of paths.entries()) await seed(path, keys[i]!);
    const snapshots = new Map<string, string>();
    for (const first of [true, false]) {
      const { service, app, http, close, store } = await boot(root);
      try {
        const list = () => service.daemon.catalog.listSessions({ limit: 10 });
        await until(async () => (await list()).length === 3);
        expect((await list()).map(s => [s.kind, s.scope.legacyId]).sort()).toEqual([
          ["assistant", "thread"], ["job", "task"], ["standing", "st-keeper"],
        ]);
        for (const path of paths) {
          const backup = path.replace(/\.sqlite$/, ".pre-2.1.sqlite");
          expect(await version(backup)).toBe(4);
          expect(await version(path)).toBe(3);
          const digest = new Bun.CryptoHasher("sha256").update(readFileSync(backup)).digest("hex");
          if (first) snapshots.set(path, digest);
          else expect(digest).toBe(snapshots.get(path)!);
        }
        expect(app.db.query("SELECT call FROM talk_change WHERE change=?").get(id)).toEqual({ call: "before" });
        expect(await (await http("rph/changes/" + id + "/undo", "POST")).json()).toMatchObject({ alreadyUndone: !first });
        expect(store.headFor(chat, null).state.world.clock).toBe(old);
      } finally { await close(); }
    }
  } finally { cleanup(root); }
}, 30_000);
