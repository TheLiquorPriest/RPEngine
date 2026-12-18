// Zero-worker Read Plane verification for turnServices passive read ops and SQL keyset pagination in sessionRoutes.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as rphClient from "rp-harness/client";
import { lineLog, openApp } from "../../src/app";
import { configOf, dataPaths } from "../../src/app/config";
import { compose } from "../../src/app/compose";
import { companyId } from "../../src/turn/rooms/company";
import { turnServices } from "../../src/turn/rooms/turn-ops";
import { sessionOps, sessionRoutes } from "../../src/turn/session-routes";

const OWNER = "readplane-owner";

async function withApp(fn: (ctx: {
  app: Awaited<ReturnType<typeof openApp>>;
  composed: ReturnType<typeof compose>;
  dir: string;
}) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "rpe-readplane-ops-"));
  const composed = compose({
    fetch: async () => new Response("{}", { status: 200 }),
    open: (() => ({ send() {}, close() {} })) as never,
    sleep: async () => {},
  });
  const app = await openApp({
    paths: dataPaths(join(dir, "data")),
    config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:9", user: OWNER } }, {}, "readplane-ops-test"),
    version: "test",
    areas: composed.areas,
    ui: null,
    log: lineLog(() => {}),
  });
  try {
    await fn({ app, composed, dir });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("turnServices passive read plane (0 SessionWorker spawns)", () => {
  test("sessions.standing, holding, carried, compactions, windows.list/read, usage.window, and watches use readPlane with 0 openSessionClient calls", async () => {
    await withApp(async ({ app, composed }) => {
      const turns = composed.turns()!;
      const rph = composed.rph()!;
      const chat = "chat-rp";
      const storyId = companyId({ user: OWNER, chat });
      const standaloneId = "standing-standalone-1";

      // Seed story session & standalone standing session in catalog.
      await rph.daemon.catalog.upsertSession({
        id: storyId,
        kind: "story",
        title: "Story",
        scope: { user: OWNER, chat },
        archived: false,
        createdAt: 1000,
        updatedAt: 2000,
        dbPath: "",
        meta: {},
      });
      await rph.daemon.catalog.upsertSession({
        id: standaloneId,
        kind: "standing",
        title: "Character Sera",
        scope: { user: OWNER, chat, key: "character:sera", definition: "character" },
        archived: false,
        createdAt: 1000,
        updatedAt: 2000,
        dbPath: "",
        meta: {},
      });

      // Seed turn ledger rows for compaction turn-span mapping.
      await app.writes.run(async (db) => {
        await db.run('INSERT INTO chat ("user", id, created, head) VALUES ($1, $2, $3, $4)', [OWNER, chat, 1000, null]);
        await db.run('INSERT INTO turn_ledger ("user", chat, turn, session, message, created) VALUES ($1, $2, $3, $4, $5, $6)', [OWNER, chat, "t1", storyId, "m1", 1100]);
        await db.run('INSERT INTO turn_ledger ("user", chat, turn, session, message, created) VALUES ($1, $2, $3, $4, $5, $6)', [OWNER, chat, "t2", storyId, "m2", 1200]);
        await db.run('INSERT INTO turn_ledger ("user", chat, turn, session, message, created) VALUES ($1, $2, $3, $4, $5, $6)', [OWNER, chat, "t3", storyId, "m3", 1900]);
      }, "seed ledger");

      // Spy on openSessionClient — MUST stay at 0 calls across all passive reads!
      const openSpy = spyOn(rphClient, "openSessionClient");
      const rp = rph.daemon.readPlane;
      const actorsSpy = spyOn(rp, "readActors").mockImplementation(async (id: string) =>
        id === storyId ? [{ id: "character:alice", name: "Alice", conversationId: 2, standing: true }] : [],
      );
      const standingSpy = spyOn(rp, "readStandingSummary").mockImplementation(async (args) =>
        args.id === standaloneId
          ? {
              session: (await rph.daemon.catalog.getSession(standaloneId))!,
              conversationId: 1,
              actor: { id: "character:sera", name: "Sera", standing: true, stretch: 4 },
              activeRun: false,
              contextInventory: { items: [{ entryId: 10, kind: "entry", inContext: true, omitted: false, tokens: 120, preview: "Sera memory" }], tokens: 120, capacity: 16000 },
              latestEntries: [],
            }
          : null,
      );
      const convSpy = spyOn(rp, "readConversation").mockImplementation(async (args) => ({
        session: (await rph.daemon.catalog.getSession(args.id))!,
        conversationId: args.conversationId ?? 1,
        view: {
          conversation: { id: args.conversationId ?? 1 },
          entries: [
            { id: 1, conversationId: 1, kind: "pi.message", model: [{ role: "user", content: "Hello harbor", timestamp: 1100 }] },
          ],
          docs: {
            "pi.inbox": { items: [{ mode: "word" }, { mode: "write" }] },
            "pi.live": {},
          },
        } as never,
        entries: [
          { id: 1, conversationId: 1, kind: "pi.message", model: [{ role: "user", content: "Hello harbor", timestamp: 1100 }] },
        ] as never,
        hasEarlier: false,
        taskGraph: { tasks: {} } as never,
        actors: [{ id: "character:alice", name: "Alice", conversationId: 2, standing: true }],
        rooms: [{ id: "play/stage", members: ["lead", "character:alice"], parts: { brief: "At the dock" }, revision: 3, messageCount: 1 }],
        pendingApprovals: [],
        pendingQuestions: [{ taskId: 9, key: "q1", question: "Ready?", conversationId: 2 }],
        contextInventory: {
          items: [{ entryId: 5, kind: "compaction", inContext: true, omitted: false, tokens: 200, preview: "Summary prose" }],
          tokens: 200,
          capacity: 32000,
        },
        activeRun: false,
      }));
      const invSpy = spyOn(rp, "readContextInventory").mockImplementation(async () => ({
        items: [
          { entryId: 4, kind: "compaction", inContext: false, omitted: true, tokens: 0, preview: "Old superseded summary" },
          { entryId: 5, kind: "compaction", inContext: true, omitted: false, tokens: 180, preview: "Harbor treaty signed" },
        ],
        tokens: 180,
        capacity: 32000,
      }));
      const compSpy = spyOn(rp, "listCompactions").mockImplementation(async () => [
        { entryId: 5, conversationId: 1, head: 3, at: 1500, summary: "Harbor treaty signed.", tokens: 1400, kind: "pi.compaction" },
        { entryId: 4, conversationId: 1, head: 1, at: 1150, summary: "Old superseded summary.", tokens: 600, kind: "pi.compaction" },
      ]);
      const roomsSpy = spyOn(rp, "readRooms").mockImplementation(async (args) => ({
        rooms: [
          { id: "play/stage", members: ["lead", "character:alice"], parts: { brief: "At the dock" }, revision: 3, messageCount: 1 },
          { id: "play/secret/room", members: ["lead"], parts: {} as Record<string, string>, revision: 1, messageCount: 0 },
        ],
        messages: args.roomId === "play/stage" ? [{ id: 1, roomId: "play/stage", actorId: "lead", text: "Enter quietly.", at: 1120 }] : undefined,
      }));
      const winSpy = spyOn(rp, "readUsageWindow").mockImplementation(async (args) => ({
        sessionId: args.id,
        conversationId: args.conversationId ?? 1,
        contextInventory: {
          items: [{ entryId: 5, kind: "entry", inContext: true, omitted: false, tokens: 450, preview: "x" }],
          tokens: 450,
          capacity: 32000,
        },
      }));

      const svc = turnServices(app, turns.env, rph, () => turns, () => {});
      try {
        const standing = await svc.sessions.standing(OWNER, chat);
        expect(standing.length).toBe(2);
        const alice = standing.find((s) => s.key === "character:alice")!;
        expect(alice.state).toBe("waiting");
        expect(alice.waiting).toEqual({ words: 2, payloads: 1 });
        expect(alice.window).toEqual({ tokens: 200, of: 32000 });
        const sera = standing.find((s) => s.key === "character:sera")!;
        expect(sera.stretches).toBe(4);
        expect(sera.window).toEqual({ tokens: 120, of: 16000 });

        const heldAlice = await svc.sessions.holding(OWNER, chat, "character:alice");
        expect(heldAlice?.tokens).toBe(180);
        expect(heldAlice?.items[1]).toMatchObject({ name: "5", kind: "compaction", what: "Harbor treaty signed", state: "carried" });
        const heldSera = await svc.sessions.holding(OWNER, chat, "character:sera");
        expect(heldSera?.key).toBe("character:sera");

        expect(await svc.sessions.carried({ user: OWNER, chat, session: storyId }, "nothing")).toBe("");
        expect(await svc.sessions.carried({ user: OWNER, chat, session: storyId }, "continuing")).toBe("Hello harbor");

        const compactions = await svc.sessions.compactions({ user: OWNER, chat, session: storyId });
        expect(compactions).toHaveLength(2);
        expect(compactions[0]).toMatchObject({
          id: "4",
          summary: "Old superseded summary.",
          of: "turns",
          turns: ["t1"],
          at: 1150,
          before: 600,
          after: 0,
          stands: false,
          undone: true,
        });
        expect(compactions[1]).toMatchObject({
          id: "5",
          summary: "Harbor treaty signed.",
          of: "turns",
          turns: ["t2"],
          at: 1500,
          before: 1400,
          after: 180,
          stands: true,
        });

        const listedRooms = await svc.windows.list({ user: OWNER, chat, session: storyId });
        expect(listedRooms.map((r) => r.id)).toEqual(["play/stage"]);
        const readRoom = await svc.windows.read({ user: OWNER, chat, session: storyId }, "play/stage");
        expect(readRoom?.parts[0]).toMatchObject({ name: "brief", text: "At the dock" });
        expect(readRoom?.conversation[0]).toMatchObject({ id: "1", from: "lead", text: "Enter quietly." });

        const gauge = await svc.usage.window({ user: OWNER, chat, session: storyId }, "character:alice");
        expect(gauge).toMatchObject({ used: 450, window: 32000 });

        const watched = await svc.watches({ user: OWNER, chat, session: storyId });
        expect(watched?.id).toBe(storyId);
        expect(watched?.rooms.length).toBe(1);

        expect(openSpy).not.toHaveBeenCalled();
        expect(Object.keys(rph.daemon.workers.state())).toHaveLength(0);
        expect(standingSpy).toHaveBeenCalled();
        expect(convSpy).toHaveBeenCalled();
        expect(invSpy).toHaveBeenCalled();
        expect(compSpy).toHaveBeenCalled();
        expect(roomsSpy).toHaveBeenCalled();
        expect(winSpy).toHaveBeenCalled();
        expect(actorsSpy).toHaveBeenCalled();
      } finally {
        await svc.close();
        openSpy.mockRestore();
        actorsSpy.mockRestore();
        standingSpy.mockRestore();
        convSpy.mockRestore();
        invSpy.mockRestore();
        compSpy.mockRestore();
        roomsSpy.mockRestore();
        winSpy.mockRestore();
      }
    });
  });

  test("sessionOps measurements and turns endpoints paginate via SQL keyset cursors with deterministic tie-breakers", async () => {
    await withApp(async ({ app, composed }) => {
      const turns = composed.turns()!;
      const rph = composed.rph()!;
      const chat = "chat-page";
      const sessionId = "sess-page-1";
      await rph.daemon.catalog.upsertSession({
        id: sessionId,
        kind: "story",
        title: "Paged",
        scope: { user: OWNER, chat },
        archived: false,
        createdAt: 1000,
        updatedAt: 2000,
        dbPath: "",
        meta: {},
      });
      await app.writes.run(async (db) => {
        for (const [id, at] of [["m1", 100], ["m2", 200], ["m3", 200], ["m4", 300]] as const) {
          await db.run('INSERT INTO measurement ("user", id, at, report) VALUES ($1, $2, $3, $4)', [
            OWNER,
            id,
            at,
            JSON.stringify({ ran: at, connection: "c", model: "m", judge: { connection: "j", model: "jm" }, script: "s", modes: [], recommendation: "ok" }),
          ]);
        }
        await db.run('INSERT INTO chat ("user", id, created, head) VALUES ($1, $2, $3, $4)', [OWNER, chat, 1000, null]);
        for (const [rid, turn, recv] of [
          ["r1", "t1", 10],
          ["r2", "t2", 20],
          ["r3", "t3", 20],
          ["r4", "t2", 25],
          ["r5", "t4", 30],
        ] as const) {
          await db.run('INSERT INTO turn_run ("user", id, chat, session, turn, kind, status, received) VALUES ($1, $2, $3, $4, $5, \'new\', \'done\', $6)', [OWNER, rid, chat, sessionId, turn, recv]);
        }
      }, "seed paging");

      const ops = sessionOps({ turns, writes: app.writes, files: app.paths.files, log: app.log });
      const mPage1 = await ops.measurements(OWNER, { limit: 2 });
      expect(mPage1.items.map((i) => i.id)).toEqual(["m4", "m3"]);
      expect(mPage1.next).toBe("m3");
      const mPage2 = await ops.measurements(OWNER, { after: mPage1.next!, limit: 2 });
      expect(mPage2.items.map((i) => i.id)).toEqual(["m2", "m1"]);
      expect(mPage2.next).toBeNull();

      // Invoke the actual GET /api/v1/chats/:chat/sessions/:session/turns route handler
      const routes = sessionRoutes({ turns, writes: app.writes, files: app.paths.files, log: app.log });
      const turnsRoute = routes.find((r) => r.method === "GET" && r.path.endsWith("/turns"))! as unknown as {
        handle: (arg: { user: string; params: { chat: string; session: string }; query: { after?: string; limit: number } }) => Promise<{ items: { turn: string; n: number | null; at: number; runs: string[] }[]; next: string | null }>;
      };
      const t1 = await turnsRoute.handle({ user: OWNER, params: { chat, session: sessionId }, query: { limit: 2 } });
      expect(t1.items.map((i) => i.turn)).toEqual(["t4", "t3"]);
      expect(t1.next).toBe("t3");
      const t2 = await turnsRoute.handle({ user: OWNER, params: { chat, session: sessionId }, query: { after: t1.next!, limit: 2 } });
      expect(t2.items.map((i) => i.turn)).toEqual(["t2", "t1"]);
      expect(t2.items[0]?.runs).toEqual(["r2", "r4"]);
      expect(t2.next).toBeNull();
    });
  });
});
