// Real restart & wait integration tests (Task 4.99 (b)-(c)): closing the application and reopening
// on the exact same disk and SQLite state to verify:
// 1. An approval asked before a restart stays waiting in `approval`, `preload()` marks the parked
//    turn interrupted and keeps `turn_halted`, resuming via drawer `halted:` and answering via
//    MCP/CLI (`lre_chip`) -> drawer `calls.run` -> `POST /approvals/:approval/answer` ->
//    `harness.approvals.answer` completes the parked tool call once.
// 2. A job approval survives restart and completes when answered via `POST /jobs/:job/questions/:question/answer`.
// 3. `POST /turns/:turn/stop` stops a turn parked in a closed seat database across restart via
//    `harness.live.stopTurn`, `preload()` derives the interrupted mark from RPH's durable record even
//    after a clean shutdown, and `previousRunMs` waits on & stops active RPH pieces via the harness.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateHarnessOptions } from "rp-harness";
import { type Answer, gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { EXTENSION_IDENTIFIER, readRegistration, REGISTRATION_FILE } from "../../src/adapter/lumiverse/pipe-wire";
import { LumiverseSession } from "../../src/adapter/lumiverse/session";
import { dataPaths, openApp, SecretsFile } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { kit } from "../../src/cli/agent-kit";
import type { HostConnection } from "../../src/cli/connection";
import type { KitContext } from "../../src/cli/kit-api";
import { McpServer, type RpcReply } from "../../src/cli/mcp";
import { KeyedQueue } from "../../src/cli/tools";
import { hashJson } from "../../src/shared/hash";
import { STARTER_WORLDS } from "../../src/packs";
import { startExtension } from "../../src/ext/start";
import type { StateView } from "../../src/shared/state-view";
import type { TurnReply } from "../../src/shared/api";
import { recordDurableInterrupted } from "../../src/turn/waits";
import { CALLS } from "../../src/ui/kept/calls/list";
import type { CallContext } from "../../src/ui/kept/client";
import { runOfTurn } from "../../src/ui/kept/play/activity";
import { REAL_CLOCK } from "../ext/rig";
import { StandInDb } from "../standin/db";
import { LumiverseServer } from "../standin/http";
import { ADMIN, installRpe } from "../standin/install";
import { StandIn } from "../standin/lumiverse";
import { acceptWholeFiles, CHARACTER, CHAT, CONNECTION, GREETING, LEGACY_WHOLE_AUTHOR, PRESET, USER } from "./bed";

const PASSWORD = "brass and lamp oil";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => undefined);
});

async function openWaitsBed(options: { answers: Answer[]; global?: string; standingLead?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), "rpe-waits-restart-"));
  const paths = dataPaths(join(root, "rpe"));
  await prepareDataFolder(paths);
  await writeFile(paths.globalConfig, `stack: { off: [rules/owed] }\npermissions:\n  engine: confirm\n  story: confirm\n  world: confirm\n${options.global ?? ""}`, "utf8");
  await mkdir(join(paths.files, ".agents"), { recursive: true });
  if (options.standingLead === true) {
    const dir = join(paths.files, ".agents", "author");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "agent.yml"), 'description: "Standing Author for restart test."\ntier: "top"\nlane: "none"\nstanding: true\nhearsAtWork: true\nenabled: true\n', "utf8");
    await writeFile(join(dir, "context.yml"), 'reads:\n  "*": "off"\ngiven:\n  "*": "off"\n  "turn:start": "on"\nas:\n  session:\n    prompt:\n      system-prompt: "on"\n', "utf8");
    await writeFile(join(dir, "tools.yml"), 'tools:\n  world_apply: "held"\n', "utf8");
    await writeFile(join(dir, "permissions.yml"), 'windows:\n  "*": "write"\nrecords:\n  story: "yes"\n  world: "yes"\n  cast: "yes"\n', "utf8");
    await writeFile(join(dir, "system-prompt.md"), "You are the standing Author. Reply inside <reply>...</reply> tags.\n", "utf8");
  } else {
    await writeFile(join(paths.files, ".agents", "author.md"), LEGACY_WHOLE_AUTHOR, "utf8");
  }

  const db = new StandInDb();
  db.write({ user: [{ id: USER, name: "Marlow", email: "marlow@example.invalid", username: "marlow" }], characters: [], chats: [], messages: [], world_books: [], world_book_entries: [], personas: [], presets: [], settings: [], message_breakdowns: [] });
  db.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  const host = new StandIn();
  host.db = db;
  host.presets.set(PRESET, {
    id: PRESET,
    name: "Lamp",
    blocks: [
      { id: "b-main", name: "Main", role: "system", content: "You narrate a lighthouse on Gannet Rock." },
      { id: "b-history", name: "Chat History", role: "system", content: "", marker: "chat_history" },
    ],
  });
  host.addChat({ id: CHAT, user: USER, name: "The lighthouse", character: CHARACTER, messages: [{ id: "m-greeting", role: "assistant", content: GREETING }] });

  const server = new LumiverseServer({ clock: REAL_CLOCK, db, host, accounts: [{ id: USER, username: "marlow", password: PASSWORD }] });
  const { id: extId } = await installRpe(host, { code: (api) => startExtension(api) });
  const signIn = await new LumiverseSession({ base: server.base, fetch: server.fetch, signIn: null, save: async () => undefined, owner: () => USER, clock: REAL_CLOCK, log: () => undefined }).signIn("marlow", PASSWORD);
  await new SecretsFile(paths.secrets).write("lumiverse", { ...signIn });

  cleanups.push(async () => {
    await host.spindle.disable(ADMIN, extId);
    await server.stop();
    await db.close();
    await rm(root, { recursive: true, force: true });
  });

  const model = scriptedModel(options.answers, { contextWindow: 128_000, maxTokens: 4_000 });
  const config = configOf({ port: 0, lumiverse: { url: server.base, user: USER, database: db.path, connection: CONNECTION } }, {}, "waits restart test");
  let providerKey: string | null = null;

  const until = async <T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> => {
    const end = Date.now() + Math.max(10_000, Math.floor(Number(process.env.RPE_TEST_LIMIT_MS ?? 30_000) / 3));
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(5);
    }
  };

  const startApp = async () => {
    const listed = rigModels([model]);
    const scripted: Pick<CreateHarnessOptions, "models"> = {
      models: {
        models: () => listed,
        agentModel: async (choice) => model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort),
      },
    };
    const composition = compose({ fetch: server.fetch, open: server.open, harness: scripted });
    const app = await openApp({ paths, config, version: "waits-test", areas: [...composition.areas], ui: null });
    const turns = composition.turns();
    if (turns === null) throw new Error("turn lane missing");
    providerKey ??= (await app.auth.makeKey("provider")).key;
    const token = (await app.auth.mintPageToken(USER, "extension")).token;
    const listening = await app.start();
    const origins = new Set([new URL(listening.url).origin, new URL(listening.loopback).origin]);
    for (const origin of origins) host.servers.set(origin, (request) => fetch(request));
    await until("extension registration", () => {
      const registered = readRegistration(JSON.parse(host.readFile(`users/${USER}/extensions/${EXTENSION_IDENTIFIER}/${REGISTRATION_FILE}`) ?? "null"));
      return registered !== null && origins.has(new URL(registered.base).origin) ? registered : null;
    });
    await until("event socket open", () => composition.door.lumiverse()?.events.open);
    host.connections.set(CONNECTION, { id: CONNECTION, base: `${listening.url}/v1`, key: providerKey, model: "rpe" });

    const page = async <T>(method: "GET" | "POST", path: string, body?: unknown) => {
      const res = await fetch(`${listening.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as T };
    };

    const callContext: CallContext = {
      chat: () => CHAT,
      world: () => null,
      reality: () => null,
      looking: () => false,
      client: {
        async call(routeKey, params, reqOpts) {
          const [method, rawPath] = routeKey.split(" ") as ["GET" | "POST", string];
          let path = rawPath;
          for (const [k, v] of Object.entries((params ?? {}) as Record<string, string>)) path = path.replace(`:${k}`, encodeURIComponent(v));
          const qs = reqOpts && "query" in reqOpts && reqOpts.query ? `?${new URLSearchParams(reqOpts.query as Record<string, string>).toString()}` : "";
          const out = await page<unknown>(method, `${path}${qs}`, reqOpts && "body" in reqOpts ? reqOpts.body : undefined);
          if (out.status >= 400) throw new Error(`HTTP ${out.status}: ${JSON.stringify(out.body)}`);
          return out.body as never;
        },
      },
    };

    return { app, composition, turns, page, callContext, close: () => app.close() };
  };

  let current = await startApp();
  cleanups.push(() => current.close());
  await acceptWholeFiles(current as never, CHAT);

  // Seed world and attach chat on first open if not already created.
  const world = structuredClone(STARTER_WORLDS.fantasy_town("w-waits", "Fernwick"));
  const rev = hashJson(world);
  await current.app.writes.run(() => {
    const store = current.turns.store.user(USER);
    store.putWorld(rev, world);
    store.createChat({ id: CHAT, world: world.id, revision: rev });
  });

  return {
    get current() {
      return current;
    },
    host,
    db,
    model,
    until,
    restart: async () => {
      await current.close();
      current = await startApp();
      cleanups.push(() => current.close());
    },
  };
}

describe("Waits and approvals across real restarts (4.99 (b)-(c))", () => {
  test("an approval asked before a real restart stands in approval, gets interrupted mark + halted entry, resumes via drawer halted chip, and completes when answered via MCP lre_chip", async () => {
    const bed = await openWaitsBed({
      answers: [
        { pieces: [{ text: "<intent>Pass thirty minutes.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 30, source: { from: "prose" } }] } }] },
        { pieces: [{ text: "<reply>Half an hour slips by.</reply>" }] },
      ],
    });

    bed.host.send(CHAT, "Wait a bit.");
    const firstGen = bed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

    // Wait for the approval chip / SQLite row before shutting down.
    const approvalBefore = await bed.until("approval waiting before restart", () => bed.current.turns.approvals.waitingIn(USER, CHAT)[0]);
    const turnId = approvalBefore.turn!;
    expect(approvalBefore.tool).toBe("world_apply");

    // Clean restart closing SQLite & RPH cleanly (`app.close()` -> `stopping()` -> `harness.close()`), then reopen on the same disk folder.
    await bed.restart();
    await firstGen.catch(() => undefined);

    // 1. Approval row was NOT wiped on startup, and `turn_mark` has "interrupted" even after a clean close (derived from RPH durable record).
    const waitingAfter = bed.current.turns.approvals.waitingIn(USER, CHAT);
    expect(waitingAfter.map((q) => [q.id, q.state])).toEqual([[approvalBefore.id, "waiting"]]);
    expect(bed.current.turns.marks.ofTurn(USER, turnId).map((m) => m.kind)).toContain("interrupted");

    // 2. `/halted` holds the parked turn immediately after startup.
    const halted = await bed.current.page<{ halted: { turn: string; parked: boolean }[] }>("GET", `/api/v1/chats/${CHAT}/halted`);
    expect(halted.body.halted.map((h) => [h.turn, h.parked])).toEqual([[turnId, true]]);

    // 3. Resume via the Lumiverse drawer chip (`halted:<turn>` -> `POST /api/v1/chats/:chat/turns/:turn/go-on`).
    type KeptChipRequest = Extract<Parameters<(typeof CALLS)[number]["takes"]>[0], { type: "lre.chip" }>;
    const resumeReq: KeptChipRequest = { type: "lre.chip", chatId: CHAT, chip: `halted:${turnId}`, choice: "resume" };
    await CALLS.find((f) => f.takes(resumeReq))!.serve(resumeReq, bed.current.callContext);

    // Wait for the resumed run to hold on the same approval question again (or stand in waiting).
    await bed.until("resumed run active and waiting approval", () => bed.current.turns.harness.live.running(USER).some((r) => r.scope.chat === CHAT && r.scope.turn === turnId));

    // 4. Answer via MCP server (`lre_chips` + `lre_chip`) -> `CALLS` (`lre.chip` for `approval:`) -> `POST /approvals/:approval/answer` -> `harness.approvals.answer`.
    const queue = new KeyedQueue();
    const requestBridge = async (type: string, body: unknown) => {
      if (type === "lre.state.get") {
        const state = await bed.current.page<StateView>("GET", `/api/v1/chats/${CHAT}/state`);
        return { view: state.body, activity: null };
      }
      if (type === "lre.chip") {
        const chipReq: KeptChipRequest = { ...(body as Omit<KeptChipRequest, "type">), type: "lre.chip" };
        return await CALLS.find((f) => f.takes(chipReq))!.serve(chipReq, bed.current.callContext);
      }
      throw new Error(`unexpected ask: ${type}`);
    };
    const ctx = {
      readFile: () => "",
      readOnly: false,
      connection: () => ({ request: requestBridge }),
      serialize: <T>(key: string, work: () => Promise<T>) => queue.run(key, work),
    } as unknown as KitContext;
    const mcp = new McpServer({ readOnly: false, kit: () => kit, ready: async () => undefined, context: ctx });

    const listed = (await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lre_chips", arguments: { chatId: CHAT } } })) as RpcReply & { result: { content: { text: string }[] } };
    expect(listed.result.content[0]?.text).toContain(`approval:${approvalBefore.id}`);

    const answered = (await mcp.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "lre_chip", arguments: { chatId: CHAT, chip: `approval:${approvalBefore.id}`, choice: "go" } },
    })) as RpcReply & { result: { isError?: boolean } };
    expect(answered.result.isError).toBeUndefined();

    // Verify tool completed cleanly, turn settled with reply, approval marked answered, and halted cleared.
    await bed.until("resumed turn finishes after approval", () => bed.current.turns.store.user(USER).turn(turnId)?.status === "done" && bed.current.turns.runs.ofChat(USER, CHAT).length === 0);
    expect(bed.current.turns.approvals.waitingIn(USER, CHAT)).toEqual([]);
    expect(bed.host.chats.get(CHAT)?.messages.at(-1)?.content).toBe("Half an hour slips by.");
  }, 15_000);

  test("a job approval asked before restart survives startup and completes when answered via POST /api/v1/jobs/:job/questions/:question/answer", async () => {
    const bed = await openWaitsBed({
      answers: [
        { pieces: [{ call: "roll", args: { sum: "2+2" } }] },
        { pieces: [{ text: "Job rolled four." }] },
      ],
    });

    const started = await bed.current.page<{ job: { id: string } }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "gm", brief: "Roll once." });
    expect(started.status).toBe(200);
    const jobId = started.body.job.id;

    const asked = await bed.until("job approval waiting before restart", () => bed.current.turns.approvals.ofJob(USER, jobId).find((q) => q.state === "waiting"));

    await bed.restart();

    // Job auto-resumes across restart; question stands with the same id in approval table and answers cleanly via the web job-question route.
    expect(bed.current.turns.approvals.ofJob(USER, jobId).map((q) => [q.id, q.state])).toEqual([[asked.id, "waiting"]]);
    const ans = await bed.current.page<{ answered: boolean; state?: string }>("POST", `/api/v1/jobs/${jobId}/questions/${encodeURIComponent(asked.id)}/answer`, { go: true });
    expect(ans).toEqual({ status: 200, body: { answered: true, state: "answered" } });

    const doneJob = await bed.until("job to finish done", async () => {
      const r = await bed.current.page<{ job: { state: string } }>("GET", `/api/v1/jobs/${jobId}/record`);
      return r.body.job.state === "done" ? r.body.job : null;
    });
    expect(doneJob.state).toBe("done");
  });

  test("stop routes through harness for parked turns, and previousRunMs waits on & stops an active harness run even after reply release", async () => {
    const afterGate = gate();
    const bed = await openWaitsBed({
      global: "limits:\n  previousRunSeconds: 0.08\n",
      answers: [
        // Turn 1: waits at a tool call for clean restart/stop test.
        { pieces: [{ text: "<intent>Wait at apply.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 10, source: { from: "prose" } }] } }] },
        // Turn 2: releases reply FIRST, then holds at `afterGate` so it stays running until Turn 3 hits `previousRunSeconds`.
        { pieces: [{ text: "<intent>Reply then lingering work.</intent>" }, { text: "<reply>First reply.</reply>" }, { call: "todo", args: { items: [{ text: "wait", done: false }] } }] },
        { pieces: [{ hold: afterGate }, { text: "Todo finished." }] },
        // Turn 3: runs after Turn 2 hits previousRunSeconds and stops Turn 2 through harness.
        { pieces: [{ text: "<intent>Next exchange.</intent>" }, { text: "<reply>Second reply.</reply>" }] },
      ],
    });

    // Subtest A: Parked turn after clean restart can be stopped directly via POST /turns/:turn/stop (`harness.live.stopTurn`).
    bed.host.send(CHAT, "Start turn 1.");
    const t1Gen = bed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const q1 = await bed.until("turn 1 waiting approval", () => bed.current.turns.approvals.waitingIn(USER, CHAT)[0]);
    const t1 = q1.turn!;

    await bed.restart();
    await t1Gen.catch(() => undefined);

    expect((await bed.current.turns.harness.live.waiting(USER, CHAT)).some((w) => w.scope.turn === t1)).toBe(true);
    const stopRes = await bed.current.page<{ stopped: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${t1}/stop`);
    expect(stopRes).toEqual({ status: 200, body: { stopped: true } });
    expect((await bed.current.turns.harness.live.waiting(USER, CHAT)).some((w) => w.scope.turn === t1)).toBe(false);

    // Clear halted row via letGo or next turn (Turn 2 starts fresh!).
    // Subtest B: Turn 2 releases reply cleanly while its delegate stays running on afterGate in RPH.
    bed.host.send(CHAT, "Start turn 2.");
    const t2Reply = await bed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(t2Reply.error).toBeNull();
    const t2Run = await bed.until("turn 2 active in RPH", () => bed.current.turns.harness.live.running(USER).find((r) => r.scope.chat === CHAT));
    expect(t2Run.scope.turn).toBeTruthy();

    // Start Turn 3: previousRunWait waits ~80ms (`previousRunSeconds: 0.08`) on Turn 2, stops it through `harness.live.stopTurn`, and finishes Turn 3!
    bed.host.send(CHAT, "Start turn 3.");
    const beganTurn3 = Date.now();
    const t3Reply = await bed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(Date.now() - beganTurn3).toBeGreaterThanOrEqual(50);
    expect(t3Reply.error).toBeNull();
    expect(bed.host.chats.get(CHAT)?.messages.at(-1)?.content).toBe("Second reply.");
    expect(bed.current.turns.harness.live.running(USER).some((r) => r.scope.turn === t2Run.scope.turn)).toBe(false);
  }, 15_000);

  test("standing-lead open turn interrupted mid-run populates turn_halted and interrupted mark via recordDurableInterrupted even when waiting reports st-author or is empty, and runOfTurn preserves Resume chip", async () => {
    const bed = await openWaitsBed({
      standingLead: true,
      answers: [
        { pieces: [{ text: "<intent>Pass thirty minutes.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 30, source: { from: "prose" } }] } }] },
        { pieces: [{ text: "<reply>Thirty minutes pass.</reply>" }] },
      ],
    });

    bed.host.send(CHAT, "Wait half an hour.");
    const firstGen = bed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

    const approvalBefore = await bed.until("standing author waiting on approval before restart", () => bed.current.turns.approvals.waitingIn(USER, CHAT)[0]);
    const turnId = approvalBefore.turn!;

    // Graceful restart while the standing-lead turn is open (`released === null`).
    await bed.restart();
    await firstGen.catch(() => undefined);

    const latest = bed.current.turns.runs.ofTurn(USER, turnId).at(-1)!;
    expect(bed.current.turns.store.user(USER).turn(turnId)?.status).toBe("open");
    expect(latest.released).toBeNull();
    expect(latest.session).not.toBe("st-author");
    // End-to-end verification on RPH 1.2.2.4.11: graceful restart natively populated `turn_halted` and `/halted`!
    expect(bed.current.turns.halted.of(USER, turnId)).toMatchObject({ turn: turnId, chat: CHAT, session: latest.session, cause: "restart" });
    const haltedRoute = await bed.current.page<{ halted: { turn: string; cause: string }[] }>("GET", `/api/v1/chats/${CHAT}/halted`);
    expect(haltedRoute.status).toBe(200);
    expect(haltedRoute.body.halted).toEqual([expect.objectContaining({ turn: turnId, cause: "restart" })]);

    const clearHaltedAndMarks = async () => {
      await bed.current.app.writes.run((db) => {
        db.run("DELETE FROM turn_halted WHERE user = ? AND turn = ?", [USER, turnId]);
        db.run("DELETE FROM turn_mark WHERE user = ? AND turn = ?", [USER, turnId]);
      });
    };

    const haltedAt = Date.now();
    const fakeResumable = (seen: string[]) => ({
      resumable: async (scope: { user: string; chat?: string; session: string }) => {
        seen.push(scope.session);
        if (scope.session !== latest.session) return undefined;
        return {
          scope: { user: USER, chat: CHAT, session: latest.session, turn: turnId },
          cause: "restart" as const,
          at: haltedAt,
          calls: 1,
          usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 20 },
          ms: 500,
          shown: "",
          lead: { definition: "author", connection: "c", model: "m" },
          points: [],
          whole: true,
          parked: false,
        };
      },
      answer: bed.current.turns.resumes.answer,
      jobResume: bed.current.turns.resumes.jobResume,
      jobResumable: bed.current.turns.resumes.jobResumable,
    });

    // 1. Standing-stretch wait (`session: "st-author"`) resolves to `latest.session` and persists `turn_halted` + `interrupted` mark.
    await clearHaltedAndMarks();
    const seenA: string[] = [];
    await recordDurableInterrupted({
      db: bed.current.turns.store.db,
      writes: bed.current.app.writes,
      store: bed.current.turns.store,
      runs: bed.current.turns.runs,
      marks: bed.current.turns.marks,
      halted: bed.current.turns.halted,
      resumes: fakeResumable(seenA),
      harness: {
        ...bed.current.turns.harness,
        live: {
          ...bed.current.turns.harness.live,
          waiting: async () => [
            {
              what: "stretch" as const,
              run: "r-st",
              scope: { user: USER, chat: CHAT, session: "st-author", turn: turnId },
              agent: { id: "author-1", definition: "author", key: "author" },
              wait: { on: "taken-up" as const },
              since: haltedAt,
            },
          ],
        },
      },
      owner: USER,
      skipTurns: new Set(),
      haltable: { new: true, swipe: true, regenerate: true, resume: true },
      now: haltedAt,
    });
    expect(seenA).toEqual([latest.session]);
    expect(bed.current.turns.halted.of(USER, turnId)).toMatchObject({
      turn: turnId,
      chat: CHAT,
      session: latest.session,
      cause: "restart",
    });
    expect(bed.current.turns.marks.ofTurn(USER, turnId).map((m) => m.kind)).toContain("interrupted");

    // 2. Empty `waiting` (e.g. restart landed between requests) still discovers the open turn from `rpe.db` on `latest.session`.
    await clearHaltedAndMarks();
    const seenB: string[] = [];
    await recordDurableInterrupted({
      db: bed.current.turns.store.db,
      writes: bed.current.app.writes,
      store: bed.current.turns.store,
      runs: bed.current.turns.runs,
      marks: bed.current.turns.marks,
      halted: bed.current.turns.halted,
      resumes: fakeResumable(seenB),
      harness: {
        ...bed.current.turns.harness,
        live: {
          ...bed.current.turns.harness.live,
          waiting: async () => [],
        },
      },
      owner: USER,
      skipTurns: new Set(),
      haltable: { new: true, swipe: true, regenerate: true, resume: true },
      now: haltedAt,
    });
    expect(seenB).toEqual([latest.session]);
    expect(bed.current.turns.halted.of(USER, turnId)).toMatchObject({
      turn: turnId,
      chat: CHAT,
      session: latest.session,
      cause: "restart",
    });
    expect(bed.current.turns.marks.ofTurn(USER, turnId).map((m) => m.kind)).toContain("interrupted");

    // 3. Chat chip `runOfTurn` preserves Resume (`activity.halted`) even when `turn.trace` has `run_started` with no `run_ended` and `status === "stopped"`.
    const turnRead = await bed.current.page<TurnReply>("GET", `/api/v1/chats/${CHAT}/turns/${turnId}`);
    const syntheticTurn: TurnReply = {
      ...turnRead.body,
      status: "stopped",
      trace: [
        {
          seq: 1,
          run: "r-interrupted",
          scope: { user: USER, chat: CHAT, session: latest.session, turn: turnId },
          at: haltedAt - 100,
          agent: { id: "author-1", definition: "author", key: "author" },
          event: { kind: "run_started", run: "turn", lead: "author" },
        },
      ],
    };
    const runLine = runOfTurn(CHAT, syntheticTurn, [
      {
        turn: turnId,
        message: latest.target,
        cause: "restart",
        at: haltedAt,
        calls: 1,
        usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 20 },
        ms: 500,
        shown: "",
        lead: { definition: "author", connection: "c", model: "m" },
        points: [],
        whole: true,
        parked: false,
        tried: null,
      },
    ]);
    expect(runLine.activity?.halted?.turn).toBe(turnId);
    expect(runLine.activity?.state).toBe("failed");
  }, 15_000);
});
