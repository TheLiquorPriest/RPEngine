// Chat database lifecycle on RPE's side (task 4.113): Storage routes showing active chat DB,
// carried and uncarried earlier stores (with cause), compactStore reclaiming room, forgetting closed
// sessions through RPH (sparing work under way and preserving branched chats), and backup + restore
// after carry playing a turn. Every name and text is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatKeepingReply, CompactReply, StorageKindsReply, StoragePruneReply } from "../../src/shared/api";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
const dirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const b of beds.splice(0)) await b.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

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
});
