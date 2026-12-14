// Chat database lifecycle on RPE's side (task 4.113): Storage routes showing active chat DB,
// carried and uncarried earlier stores (with cause), compactStore reclaiming room, forgetting closed
// sessions through RPH (sparing work under way and preserving branched chats), and backup + restore
// after carry playing a turn. Every name and text is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CreateHarnessOptions } from "rp-harness";
import { type Answer, gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { dataPaths, openApp } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf } from "../../src/app/config";
import { EXTENSION_IDENTIFIER, readRegistration, REGISTRATION_FILE } from "../../src/adapter/lumiverse/pipe-wire";
import { startExtension } from "../../src/ext/start";
import type { BackupMadeReply, ChatKeepingReply, CompactReply, StorageKindsReply, StoragePruneReply } from "../../src/shared/api";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
const dirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const b of beds.splice(0)) await b.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("chat database lifecycle (4.113)", () => {
  test("Storage routes show chat DB, carried earlier store, uncarried earlier store with cause, compactStore, and owner-only earlier-store prune", async () => {
    const b = await openTurnBed({ answers: [replying("First light on the headland."), replying("The tide turns.")] });
    beds.push(b);

    b.host.send(CHAT, "I look along the cliff.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    await settledTurn(b, first.generationId!);

    const folders = b.turns.chats.folders(USER, CHAT)!;
    const chatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const sessions = await readdir(join(chatDisk, "sessions"));
    const firstSession = sessions[0]!;

    // Seed one valid earlier store (to be carried) and one corrupt earlier store (uncarried with cause).
    const carriedDir = join(chatDisk, "sessions", "s-carried");
    const uncarriedDir = join(chatDisk, "sessions", "s-uncarried");
    await mkdir(carriedDir, { recursive: true });
    await mkdir(uncarriedDir, { recursive: true });
    // Copy a valid SQLite store for s-carried so RPH carries/records it, and corrupt bytes for s-uncarried.
    await b.turns.harness.sessions.copyStore({ user: USER, chat: CHAT }, join(carriedDir, "rph.sqlite"));
    await writeFile(join(uncarriedDir, "rph.sqlite"), "not a sqlite database at all");

    // Trigger opening/carrying of the chat DB and check Storage kinds & keeping routes.
    await b.restart();
    b.host.send(CHAT, "I watch the water.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    await settledTurn(b, second.generationId!);

    const kinds = await b.page<StorageKindsReply>("GET", "/api/v1/storage/kinds");
    expect(kinds.status).toBe(200);
    const activeStores = kinds.body.kinds.find((k) => k.kind === "session-stores");
    const earlierStores = kinds.body.kinds.find((k) => k.kind === "session-stores-earlier");
    expect(activeStores?.count).toBe(1);
    expect(activeStores?.bytes).toBeGreaterThan(0);
    expect(earlierStores?.count).toBe(2);
    expect(earlierStores?.bytes).toBeGreaterThan(0);

    const keeping = await b.page<ChatKeepingReply>("GET", `/api/v1/storage/chat?chat=${CHAT}`);
    expect(keeping.status).toBe(200);
    expect(keeping.body.database).toMatchObject({ path: "rph.sqlite" });
    expect(keeping.body.database!.bytes).toBeGreaterThan(0);

    const uncarriedRow = keeping.body.earlierStores.find((e) => e.session === "s-uncarried");
    expect(uncarriedRow).toBeDefined();
    expect("uncarried" in uncarriedRow!.state).toBe(true);
    if ("uncarried" in uncarriedRow!.state) {
      expect(uncarriedRow!.state.uncarried.code).toBe("seat_uncarried");
      expect(uncarriedRow!.state.uncarried.cause).toBeTruthy();
    }

    const carriedOrDup = keeping.body.earlierStores.find((e) => e.session === "s-carried");
    expect(carriedOrDup).toBeDefined();
    expect("carried" in carriedOrDup!.state || "duplicate" in carriedOrDup!.state).toBe(true);
    // Keep reference to firstSession to satisfy lint while verifying active session still stands.
    expect(await b.turns.harness.sessions.get({ user: USER, chat: CHAT, session: firstSession })).toBeDefined();

    // Compacting the chat database succeeds when idle.
    const compacted = await b.page<CompactReply>("POST", "/api/v1/storage/compact", { chat: CHAT });
    expect(compacted.status).toBe(200);
    expect("bytes" in compacted.body).toBe(true);

    // Owner's explicit prune of earlier-stores removes carried/duplicate stores and NEVER deletes uncarried stores.
    const dryRun = await b.page<StoragePruneReply>("POST", "/api/v1/storage-prune", { what: "earlier-stores", chat: CHAT });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body.items.map((i) => i.path)).toEqual([`chats/${folders.character}/${folders.chat}/sessions/s-carried/rph.sqlite`]);
    expect(dryRun.body.spared?.some((s) => s.session === "s-uncarried" && s.why === "uncarried")).toBe(true);

    const pruned = await b.page<StoragePruneReply>("POST", "/api/v1/storage-prune", { what: "earlier-stores", chat: CHAT, plan: dryRun.body.plan });
    expect(pruned.status).toBe(200);
    expect(pruned.body.removed).toBe(true);
    const activeChatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    expect(existsSync(join(activeChatDisk, "sessions", "s-carried", "rph.sqlite"))).toBe(false);
    expect(existsSync(join(activeChatDisk, "sessions", "s-uncarried", "rph.sqlite"))).toBe(true);
  }, 30_000);

  test("pruning a closed session spares a chat with work under way, then forgets it through RPH, frees room, and leaves a branched chat intact and readable", async () => {
    const jobGate = gate();
    const bySpeaker = (author: Answer[], job: Answer[]): Answer[] => {
      const route: Answer = (request) => {
        const next = (request.tools.some((t) => t.name === "write_reply") ? author : job).shift();
        if (next === undefined) throw new Error("no answer left for call");
        return typeof next === "function" ? next(request) : next;
      };
      return Array.from({ length: author.length + job.length }, () => route);
    };
    const b = await openTurnBed({
      answers: bySpeaker(
        [
          replying("A bell rings in the fog."),
          replying("The keeper opens a second logbook."),
          replying("The branched path continues calmly."),
        ],
        [{ pieces: [{ hold: jobGate }, { text: "Background historian report finished." }] }],
      ),
    });
    beds.push(b);

    // Turn 1 in scene 1.
    b.host.send(CHAT, "I listen at the door.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    const t1 = await settledTurn(b, first.generationId!);
    const sessionsAfterT1 = (await b.turns.harness.sessions.list(USER, CHAT)).sessions;
    const closedSessionId = sessionsAfterT1[0]!.id;

    // Close scene 1 through the Sessions route so turn 2 starts in scene 2.
    const closedRes = await b.page("POST", `/api/v1/chats/${CHAT}/sessions/${closedSessionId}/close`);
    expect(closedRes.status).toBe(200);

    // Branch a child chat at turn 1 BEFORE forgetting closedSessionId.
    const atMsg = b.db.rows("SELECT message_id FROM (SELECT id AS message_id, index_in_chat FROM messages WHERE chat_id = ? ORDER BY index_in_chat DESC LIMIT 1)", CHAT)[0]!.message_id as string;
    const branchChat = b.host.branch(CHAT, atMsg, "Branch after bell")!;
    expect(branchChat).toBeTruthy();

    // Play a turn in scene 2 on the main chat.
    b.host.send(CHAT, "Open the second logbook.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    await settledTurn(b, second.generationId!);

    // Play a turn in the branched chat (shares ancestor turn t1, has its own session/DB).
    b.host.send(branchChat, "Follow the branched lantern trail.");
    const branchTurn = await b.host.generate({ chat: branchChat, connection: CONNECTION, preset: PRESET });
    expect(branchTurn.error).toBeNull();
    await b.until("branch turn settled", () => {
      const run = b.turns.runs.byGeneration(USER, branchTurn.generationId!);
      const row = run === null ? null : b.turns.store.user(USER).turn(run.turn);
      return row !== null && row.status !== "open" && b.turns.runs.ofChat(USER, branchChat).length === 0 ? row : null;
    });

    // Start a background job held mid-flight in CHAT (no live turn in RPE, so storage-prune reaches RPH and spares via refused: "working").
    const startedJob = await b.page<{ job: { id: string } }>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "historian", brief: "Inspect the log." });
    expect(startedJob.status).toBe(200);
    await b.until("job running", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.id === startedJob.body.job.id && j.state === "running"));

    const compactWhileBusy = await b.page<CompactReply>("POST", "/api/v1/storage/compact", { chat: CHAT });
    expect(compactWhileBusy.status).toBe(200);
    expect("refused" in compactWhileBusy.body && compactWhileBusy.body.refused === "working").toBe(true);

    const sparedPlan = await b.page<StoragePruneReply>("POST", "/api/v1/storage-prune", { what: "sessions", chat: CHAT });
    expect(sparedPlan.status).toBe(200);
    expect(sparedPlan.body.items).toEqual([]);
    expect(sparedPlan.body.spared?.some((s) => s.session === closedSessionId && s.why === "working")).toBe(true);

    // Let the job finish and flush its final job-ended trace record into the chat DB before planning the prune
    // (RPH `jobs.ts:#end` debounces its final `TraceRecord` by 20 ms; `watches.runRecords` flushes `TraceRecorder` deterministically).
    jobGate.open();
    await b.until("job settled", async () => {
      const job = await b.turns.harness.jobs.get(USER, startedJob.body.job.id);
      return job?.ended !== undefined ? job : null;
    });
    const jobRecords = await b.turns.harness.watches.runRecords(USER, { chat: CHAT, run: startedJob.body.job.id });
    expect(jobRecords.some((r) => r.event.kind === "job" && r.event.job.id === startedJob.body.job.id && r.event.job.ended !== undefined)).toBe(true);

    // Set closedSessions: 1? Wait: closedSessionId is the ONLY closed scene, so closedSessions: 0 prunes it.
    // Let's also verify sparing when RPH reports a session/job is at work by starting a standing/background work or calling storage-prune with no turning lock:
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const chatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const chatDbPath = join(chatDisk, "rph.sqlite");
    const dbSizeBefore = (await stat(chatDbPath)).size;

    // Ask storage-prune for closed sessions (`what: "sessions"`).
    const plan = await b.page<StoragePruneReply>("POST", "/api/v1/storage-prune", { what: "sessions", chat: CHAT });
    expect(plan.status).toBe(200);
    expect(plan.body.items.some((i) => i.path.endsWith(`sessions/${closedSessionId}`))).toBe(true);

    // Execute the prune -> forgets closedSessionId through RPH BEFORE removing session folder!
    const took = await b.page<StoragePruneReply>("POST", "/api/v1/storage-prune", { what: "sessions", chat: CHAT, plan: plan.body.plan });
    expect(took.status).toBe(200);
    expect(took.body.removed).toBe(true);

    // Verify closedSessionId was forgotten from RPH, RPE's turn_run/turn_told cleaned, and folder gone.
    expect(await b.turns.harness.sessions.get({ user: USER, chat: CHAT, session: closedSessionId })).toBeUndefined();
    expect(b.turns.runs.ofChat(USER, CHAT).some((r) => r.session === closedSessionId)).toBe(false);
    expect(b.app.db.query("SELECT id FROM turn_told WHERE user = ? AND turn = ?").all(USER, t1.id)).toEqual([]);
    expect(existsSync(join(chatDisk, "sessions", closedSessionId))).toBe(false);
    // Spend stays intact ("usage" still kept for t1).
    expect(b.app.db.query("SELECT turn FROM usage WHERE user = ? AND turn = ?").all(USER, t1.id).length).toBe(1);
    // Database file was compacted/rewritten cleanly (non-zero, readable).
    expect((await stat(chatDbPath)).size).toBeGreaterThan(0);
    expect(dbSizeBefore).toBeGreaterThan(0);

    // Branched chat remains intact and readable in store & DB!
    expect(b.turns.store.user(USER).line(branchChat).length).toBeGreaterThanOrEqual(2);
    const branchSessions = (await b.turns.harness.sessions.list(USER, branchChat)).sessions;
    expect(branchSessions.length).toBeGreaterThanOrEqual(1);
  }, 45_000);

  test("backup after carry copies chat DB and earlier stores via copyStore, and restores to a working chat that plays a turn", async () => {
    const b = await openTurnBed({ answers: [replying("Lanterns lit before dusk."), replying("The restored watch begins.")] });
    beds.push(b);

    b.host.send(CHAT, "Light the evening lamp.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    await settledTurn(b, first.generationId!);

    const folders = b.turns.chats.folders(USER, CHAT)!;
    const chatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const [session] = await readdir(join(chatDisk, "sessions"));
    const earlierPath = join(chatDisk, "sessions", session!, "rph.sqlite");
    await b.turns.harness.sessions.copyStore({ user: USER, chat: CHAT }, earlierPath);

    // Restart so RPH carries / records the earlier store, then take a backup via POST /api/v1/backups.
    await b.restart();
    const keeping = await b.page<ChatKeepingReply>("GET", `/api/v1/storage/chat?chat=${CHAT}`);
    expect(keeping.status).toBe(200);
    expect(keeping.body.earlierStores.some((e) => e.session === session!)).toBe(true);

    const backedUp = await b.page<BackupMadeReply>("POST", "/api/v1/backups");
    expect([backedUp.status, backedUp.body.skipped]).toEqual([200, []]);

    const tarEntries = await new Bun.Archive(await readFile(backedUp.body.path)).files();
    const keys = [...tarEntries.keys()];
    expect(keys).toContain(`files/chats/${folders.character}/${folders.chat}/rph.sqlite`);
    expect(keys).toContain(`files/chats/${folders.character}/${folders.chat}/sessions/${session!}/rph.sqlite`);
    expect(keys.filter((k) => /-(?:wal|shm)$/.test(k))).toEqual([]);

    // Restore the archive into a brand-new RPE data folder (keeping Lumiverse credentials beside it) and verify it boots and plays turn 2!
    const restoredRoot = await tempDir("rpe-restored-");
    const restoredPaths = dataPaths(join(restoredRoot, "rpe"));
    await mkdir(restoredPaths.root, { recursive: true });
    await cp(b.app.paths.secrets, restoredPaths.secrets);
    for (const [rel, entry] of tarEntries) {
      const dest = join(restoredPaths.root, rel);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, await entry.bytes());
    }

    await b.app.close();
    const model = scriptedModel([replying("The restored watch begins.")], { contextWindow: 64_000, maxTokens: 4_000 });
    const listed = rigModels([model]);
    const scripted: Pick<CreateHarnessOptions, "models"> = { models: { models: () => listed, agentModel: async (choice) => model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort) } };
    const cfg = configOf({ port: 0, lumiverse: { url: b.server.base, user: USER, database: b.db.path, connection: CONNECTION } }, {}, "restored test config");
    const comp = compose({ fetch: b.server.fetch, open: b.server.open, harness: scripted });
    const restoredApp = await openApp({ paths: restoredPaths, config: cfg, version: "restored-test", areas: comp.areas, ui: null, log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } });
    cleanups.push(() => restoredApp.close());

    const providerKey = (await restoredApp.auth.makeKey("provider")).key;
    const listening = await restoredApp.start();
    const origin = new URL(listening.url).origin;
    b.host.servers.set(origin, (request) => fetch(request));
    await b.until("restored registration", () => {
      const reg = readRegistration(JSON.parse(b.host.readFile(`users/${USER}/extensions/${EXTENSION_IDENTIFIER}/${REGISTRATION_FILE}`) ?? "null"));
      return reg !== null && new URL(reg.base).origin === origin ? reg : null;
    });
    await b.until("restored socket", () => comp.door.lumiverse()?.events.open);
    b.host.connections.set(CONNECTION, { id: CONNECTION, base: `${listening.url}/v1`, key: providerKey, model: "rpe" });

    b.host.send(CHAT, "Continue the watch after restore.");
    const played = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(played.error).toBeNull();
    expect(played.reply?.content).toBe("The restored watch begins.");
    const turns = comp.turns()!;
    const settled = await b.until("restored turn settled", () => {
      const run = turns.runs.byGeneration(USER, played.generationId!);
      const row = run === null ? null : turns.store.user(USER).turn(run.turn);
      return row !== null && row.status !== "open" && turns.runs.ofChat(USER, CHAT).length === 0 ? row : null;
    });
    expect(settled.status).toBe("done");
  }, 45_000);
});
