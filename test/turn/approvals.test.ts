// RPE's approvals port (plan §6.8, 4.108): each lane's permission as the chat's config sets it,
// durable RPH-backed questions kept by RPH's id across restarts while legacy `ap-*` rows are taken
// down at startup, idempotent `asked`, `settled` on answer or takedown, and `answer` routing to
// `harness.approvals.answer`.

import { describe, expect, test } from "bun:test";
import type { PgDb, PgTx } from "../../src/app";
import type { ApprovalAnswer, ApprovalDelivery } from "../../src/shared/host-contracts";
import type { FilesPort, Log } from "rp-harness/contracts";
import { Approvals } from "../../src/turn/approvals";
import { openTestPgDb } from "../helpers/pg-test";

const SCOPE = { user: "user-a", chat: "chat-a", session: "s-1", turn: "t-1" };
const AGENT = { id: "author-1", definition: "author" };

async function port(
  chat: string,
  options: {
    db?: PgDb;
    idle?: (scope: unknown, tool: string) => Promise<boolean>;
    deliver?: (user: string, id: string, answer: ApprovalAnswer) => Promise<ApprovalDelivery>;
  } = {},
) {
  const owned = options.db === undefined ? await openTestPgDb() : null;
  const db = options.db ?? owned!.db;
  const files = {
    layers: async () => [{ level: "chat", mount: "chats/chat-a/", config: "RPE.yml" }],
    read: async () => ({ status: "read", text: chat }),
  } as unknown as Pick<FilesPort, "layers" | "read">;
  const log = { warn: () => undefined, error: () => undefined, info: () => undefined, debug: () => undefined } as unknown as Log;
  const pendingWrites: Promise<unknown>[] = [];
  const writes = {
    run: <T>(write: (d: PgTx) => Promise<T> | T): Promise<T> => {
      const p = db.tx(async (d) => await write(d));
      pendingWrites.push(p);
      return p;
    },
  };
  return {
    db,
    drain: async () => {
      await Promise.allSettled(pendingWrites);
    },
    close: async () => {
      if (owned !== null) await owned.close();
    },
    approvals: new Approvals({
      db,
      writes,
      files,
      log,
      now: () => 1000,
      ...(options.idle === undefined ? {} : { idle: options.idle }),
      ...(options.deliver === undefined ? {} : { deliver: options.deliver }),
    }),
  };
}

const ask = { id: "rph-q-1", agent: AGENT, callId: "call-1", tool: "world_apply", lane: "engine", args: {}, at: 1000 };

describe("the approvals port", () => {
  test("a lane is Auto unless the chat's config sets it, and Never or Confirm as it is set", async () => {
    const empty = await port("");
    const set = await port("permissions:\n  engine: never\n  story: confirm\n");
    try {
      expect(await empty.approvals.permission(SCOPE, "engine")).toBe("auto");
      expect(await set.approvals.permission(SCOPE, "engine")).toBe("never");
      expect(await set.approvals.permission(SCOPE, "story")).toBe("confirm");
      expect(await set.approvals.permission(SCOPE, "external")).toBe("auto");
    } finally {
      await empty.close();
      await set.close();
    }
  });

  test("asked keeps one question per RPH id, answer delivers through the harness, and settled records both answers and takedowns", async () => {
    const delivered: { user: string; id: string; answer: ApprovalAnswer }[] = [];
    const { approvals, close } = await port("", {
      deliver: async (user, id, answer) => {
        if (id === "rph-closed") return { answered: false, why: "closed" };
        if (delivered.some((d) => d.id === id)) return { answered: false, why: "settled" };
        if (id === "rph-unknown") return { answered: false, why: "unknown" };
        delivered.push({ user, id, answer });
        return { answered: true };
      },
    });
    try {
      // Idempotent asked: told twice with the same RPH id keeps one row and returns undefined so Pi Durable parks.
      expect(await approvals.asked(SCOPE, ask)).toBeUndefined();
      expect(await approvals.asked(SCOPE, ask)).toBeUndefined();
      expect((await approvals.waitingIn("user-a", "chat-a")).map((q) => [q.id, q.tool])).toEqual([["rph-q-1", "world_apply"]]);

      // Answer routes to harness.approvals.answer and settles the row; a second answer reports settled.
      expect(await approvals.answer("user-a", "rph-q-1", { go: true })).toEqual({ ok: true });
      expect(delivered).toEqual([{ user: "user-a", id: "rph-q-1", answer: { go: true } }]);
      expect((await approvals.ofTurn("user-a", "chat-a", "t-1"))[0]).toMatchObject({ id: "rph-q-1", state: "answered", answer: { go: true } });
      expect(await approvals.answer("user-a", "rph-q-1", { go: true })).toEqual({ ok: false, why: "settled" });
      expect(await approvals.answer("user-a", "rph-unknown", { go: true })).toEqual({ ok: false, why: "unknown" });
      expect(await approvals.answer("user-a", "rph-closed", { go: true })).toEqual({ ok: false, why: "closed" });

      // Declined with reason settled through `settled`, and takedown when stopped.
      expect(await approvals.asked(SCOPE, { ...ask, id: "rph-q-2", callId: "call-2" })).toBeUndefined();
      await approvals.settled(SCOPE, "rph-q-2", { answered: { go: false, reason: "not now" } });
      expect((await approvals.ofTurn("user-a", "chat-a", "t-1")).find((q) => q.id === "rph-q-2")).toMatchObject({ state: "answered", answer: { go: false, reason: "not now" } });

      expect(await approvals.asked(SCOPE, { ...ask, id: "rph-q-3", callId: "call-3" })).toBeUndefined();
      await approvals.settled(SCOPE, "rph-q-3", { takenDown: "stopped" });
      expect(await approvals.waitingIn("user-a", "chat-a")).toEqual([]);
      expect((await approvals.ofTurn("user-a", "chat-a", "t-1")).map((q) => q.state)).toEqual(["answered", "answered", "taken_down"]);
    } finally {
      await close();
    }
  });

  test("calls put to nobody (non-chat off the Assistant's lane, or idle tools) answer go immediately without keeping a row", async () => {
    const { approvals, close } = await port("permissions:\n  external: confirm\n", { idle: async (_scope, tool) => tool === "web_search" });
    try {
      expect(await approvals.asked(SCOPE, { ...ask, id: "rph-idle", tool: "web_search", lane: "external" })).toEqual({ go: true });
      expect(await approvals.asked({ user: "user-a", session: "s-no-chat" }, { ...ask, id: "rph-no-chat", lane: "engine" })).toEqual({ go: true });
      expect(await approvals.ofTurn("user-a", "chat-a", "t-1")).toEqual([]);
      expect(await approvals.waitingOf("user-a")).toEqual([]);

      expect(await approvals.asked(SCOPE, { ...ask, id: "rph-mcp", callId: "call-2", tool: "mcp_call", lane: "external" })).toBeUndefined();
      expect((await approvals.waitingIn("user-a", "chat-a")).map((q) => q.tool)).toEqual(["mcp_call"]);
    } finally {
      await close();
    }
  });

  test("at startup only legacy ap-* rows are taken down; RPH-backed questions keep waiting across restarts", async () => {
    const handle = await openTestPgDb();
    try {
      await handle.db.run(
        'INSERT INTO approval ("user", id, chat, turn, job, agent, call, tool, lane, args, asked, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, \'waiting\')',
        ["user-a", "ap-legacy-1", "chat-a", "t-1", null, JSON.stringify(AGENT), "call-old", "world_apply", "engine", "{}", 900],
      );
      await handle.db.run(
        'INSERT INTO approval ("user", id, chat, turn, job, agent, call, tool, lane, args, asked, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, \'waiting\')',
        ["user-a", "rph-kept-1", "chat-a", "t-1", null, JSON.stringify(AGENT), "call-new", "world_apply", "engine", "{}", 1000],
      );

      const { approvals, drain } = await port("", { db: handle.db });
      await drain();
      expect((await approvals.waitingIn("user-a", "chat-a")).map((q) => q.id)).toEqual(["rph-kept-1"]);
      expect((await approvals.ofTurn("user-a", "chat-a", "t-1")).map((q) => [q.id, q.state])).toEqual([
        ["rph-kept-1", "waiting"],
        ["ap-legacy-1", "taken_down"],
      ]);
    } finally {
      await handle.close();
    }
  });
});
