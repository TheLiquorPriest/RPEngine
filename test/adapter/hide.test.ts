// Old messages hidden in Lumiverse, and shown again, by RPE (`src/adapter/lumiverse/hide.ts`) on the stand-in's `bulk-hide` route: in
// batches of the size the pace names (never past Lumiverse's 500), with the pause between calls, what the door's reads held of the chat let
// go of after each call, the caller's record written before each call and taken back where Lumiverse refused it, and nothing else asked
// of Lumiverse. Every user, chat and line is invented.

import { afterEach, expect, test } from "bun:test";
import { BULK_HIDE_MOST, batchOf, createHide, HideFailed } from "../../src/adapter/lumiverse/hide";
import { createChatReadsStub } from "./stores-bed";

const USER = "user-tamsin";

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function bed(count: number) {
  const b = await createChatReadsStub(closing);
  const ids = Array.from({ length: count }, (_, i) => (i % 2 === 0 ? b.host.send("chat-1", `Line ${i} at the quay.`) : b.host.reply("chat-1", `Answer ${i} by the lamp.`)));
  const slept: number[] = [];
  const dropped: string[] = [];
  const reads = { dropChat: (chat: string) => void dropped.push(chat) };
  const hide = createHide({ session: b.session, reads, user: USER, sleep: async (ms) => void slept.push(ms) });
  const hiddenNow = (): string[] => b.db.rows("SELECT id, extra FROM messages WHERE chat_id = 'chat-1' ORDER BY index_in_chat").flatMap((r) => (JSON.parse(String(r.extra || "{}")).hidden === true ? [String(r.id)] : []));
  const calls = () => b.server.requests.filter((r) => r.method !== "GET" && !r.path.startsWith("/api/auth/")).map((r) => `${r.method} ${r.path}`);
  return { ...b, ids, hide, slept, dropped, hiddenNow, calls };
}

test("the messages go in batches of the pace's size with its pause between calls, and the door's reads let go of the chat after each", async () => {
  const { ids, hide, slept, dropped, hiddenNow, calls } = await bed(7);
  const sent: string[][] = [];
  const done = await hide.setHidden(USER, "chat-1", ids, true, { batch: 3, pauseMs: 1500 }, { before: async (batch) => void sent.push([...batch]) });
  expect(done).toEqual({ calls: 3, sent: 7, updated: 7 });
  expect(sent).toEqual([ids.slice(0, 3), ids.slice(3, 6), ids.slice(6)]);
  // A pause between two calls, none before the first or after the last.
  expect(slept).toEqual([1500, 1500]);
  expect(dropped).toEqual(["chat-1", "chat-1", "chat-1"]);
  expect(hiddenNow()).toEqual(ids);
  expect(calls()).toEqual(Array(3).fill("POST /api/v1/chats/chat-1/messages/bulk-hide"));

  await hide.setHidden(USER, "chat-1", ids.slice(2), false, { batch: 500, pauseMs: 0 });
  expect(hiddenNow()).toEqual(ids.slice(0, 2));
  expect(slept).toEqual([1500, 1500]);
});

test("a batch is a whole number from 1 to Lumiverse's 500: a larger one is 500, as Lumiverse refuses more", () => {
  expect(BULK_HIDE_MOST).toBe(500);
  expect(batchOf({ batch: 900, pauseMs: 0 })).toBe(500);
  expect(batchOf({ batch: 0, pauseMs: 0 })).toBe(1);
  expect(batchOf({ batch: 12.7, pauseMs: 0 })).toBe(12);
});

test("a call Lumiverse refuses stops the rest: what landed before it is named, and the caller takes its record of the refused batch back", async () => {
  const { host, ids, hide, hiddenNow } = await bed(5);
  const refused: string[][] = [];
  const landed: string[][] = [];
  let calls = 0;
  const failed = await hide
    .setHidden(USER, "chat-1", ids, true, { batch: 2, pauseMs: 0 }, {
      // The chat is gone from Lumiverse before the second call: Lumiverse answers 404 and changes nothing.
      before: async () => {
        if (++calls === 2) host.chats.delete("chat-1");
      },
      landed: async (batch) => void landed.push([...batch]),
      refused: async (batch) => void refused.push([...batch]),
    })
    .catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(HideFailed);
  const f = failed as HideFailed;
  expect(f.refused).toBe(true);
  expect(f.done).toEqual({ calls: 2, sent: 2, updated: 2 });
  expect(f.message).toContain("Lumiverse answered 404");
  expect(f.message).toContain("Chat not found");
  expect(landed).toEqual([ids.slice(0, 2)]);
  expect(refused).toEqual([ids.slice(2, 4)]);
  expect(hiddenNow()).toEqual(ids.slice(0, 2));
});

test("RPE writes for the user it belongs to alone", async () => {
  const { ids, hide, calls } = await bed(1);
  await expect(hide.setHidden("user-other", "chat-1", ids, true, { batch: 10, pauseMs: 0 })).rejects.toThrow("for the user it belongs to alone");
  expect(calls()).toEqual([]);
});
