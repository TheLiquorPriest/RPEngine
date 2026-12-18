// Old messages hidden in Lumiverse after a turn's reply has landed (plan 3.2.1 item 11), played through the stand-in Lumiverse: off as
// shipped nothing is asked; with `history.hide.by` set, the turn's end hides the shown messages before the latest kept through the
// stand-in's `bulk-hide`, in batches, and RPE's record holds them; the status route tells it; Unhide all shows them again and empties
// the record. Every name and line is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonValue } from "../../src/shared/json";
import type { ChatMessage } from "../standin/lumiverse";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Eleven messages before the turn: the greeting and five exchanges at the harbor. */
const EARLIER: ChatMessage[] = Array.from({ length: 11 }, (_, i) => ({ id: `old-${i}`, role: i % 2 === 1 ? "user" : "assistant", content: i % 2 === 1 ? `I ask about the tide, time ${i}.` : `The keeper answers, time ${i}.` }));

async function set(b: TurnBed, key: string, value: JsonValue): Promise<void> {
  const token = (await b.app.auth.mintPageToken(USER, "extension")).token;
  const res = await fetch(`${b.listening.url}/api/v1/settings`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ level: "chat", chat: CHAT, key, value }) });
  expect(res.status).toBe(200);
}

const hiddenInLumiverse = (b: TurnBed): string[] => b.db.rows("SELECT id, extra FROM messages WHERE chat_id = ? ORDER BY index_in_chat", CHAT).flatMap((r) => (JSON.parse(String(r.extra || "{}")).hidden === true ? [String(r.id)] : []));
const bulkCalls = (b: TurnBed) => b.server.requests.filter((r) => r.method === "POST" && r.path.endsWith("/messages/bulk-hide"));

async function playOne(b: TurnBed): Promise<void> {
  b.host.send(CHAT, "I climb the stairs.");
  await settledTurn(b, (await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET })).generationId!);
}

test("off as shipped a turn's end asks nothing; with hiding by messages on, it hides the shown messages before the latest kept in batches, the status tells it, and Unhide all shows them again", async () => {
  // A copy: the stand-in holds the chat's messages in the list it is given, and adds to it.
  const b = await openTurnBed({ answers: [replying("The lamp turns."), replying("The sea is loud.")], messages: EARLIER.map((m) => ({ ...m })) });
  beds.push(b);
  await playOne(b);
  // The status read is a round trip after the turn's end: by then a hide the end had begun would have asked Lumiverse.
  expect((await b.page<{ on: boolean; count: number }>("GET", `/api/v1/chats/${CHAT}/history/hidden`)).body).toMatchObject({ on: false, count: 0 });
  expect(bulkCalls(b)).toEqual([]);

  // "Never during a turn", as far as RPE can know it: the reply that landed counts for nothing once its run ended, but a generation
  // Lumiverse told begun that is no run's of RPE's does, until it ends.
  expect(await b.turns.lane.busy(USER, CHAT)).toBe(false);
  b.turns.lane.changed({ kind: "generation-started", chat: CHAT, generation: "gen-elsewhere", model: null });
  expect(await b.turns.lane.busy(USER, CHAT)).toBe(true);
  b.turns.lane.changed({ kind: "generation-ended", chat: CHAT, generation: "gen-elsewhere", message: null });
  await b.turns.lane.settled();
  expect(await b.turns.lane.busy(USER, CHAT)).toBe(false);

  await set(b, "history.hide.by", "messages");
  await set(b, "history.hide.keep", 4);
  await set(b, "history.hide.coveredOnly", false);
  await set(b, "history.hide.batch", 3);
  await set(b, "history.hide.pauseMs", 0);
  // He edits the reply the first turn played: until a turn is told the edit, the hide does nothing.
  const reply = b.host.chats.get(CHAT)!.messages.findLast((m) => m.role === "assistant")!;
  b.host.editMessage(CHAT, reply.id, "The lamp turns, and the keeper waves.");
  await b.until("the edit heard", () => b.turns.store.user(USER).editsHeard(CHAT));
  await b.turns.hide.afterTurn(USER, CHAT, null);
  expect(bulkCalls(b)).toEqual([]);
  await playOne(b);
  // Fifteen messages now: the latest four stay shown, the eleven before them go, three a call.
  const old = EARLIER.map((m) => m.id);
  // Waited on by the stand-in's own log of requests: reading its file meanwhile would hold off RPE's own reads of it.
  await b.until("the old messages hidden", () => bulkCalls(b).length === 4);
  expect(hiddenInLumiverse(b)).toEqual(old);
  const status = await b.page<{ count: number; first: { id: string; index: number } | null; last: { id: string; index: number } | null; on: boolean; by: string }>("GET", `/api/v1/chats/${CHAT}/history/hidden`);
  expect(status.status).toBe(200);
  expect(status.body).toMatchObject({ count: 11, first: { id: "old-0", index: 0 }, last: { id: "old-10", index: 10 }, on: true, by: "messages" });

  const unhidden = await b.page<{ shown: number; calls: number }>("POST", `/api/v1/chats/${CHAT}/history/unhide`);
  expect(unhidden).toEqual({ status: 200, body: { shown: 11, calls: 4 } });
  expect(hiddenInLumiverse(b)).toEqual([]);
  expect((await b.page<{ count: number }>("GET", `/api/v1/chats/${CHAT}/history/hidden`)).body.count).toBe(0);
});
