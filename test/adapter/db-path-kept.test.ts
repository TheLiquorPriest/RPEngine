// A chat's path read again by the reader of Lumiverse's database, which reads again only the messages whose marks moved since its last
// read: after each change Lumiverse makes to a message without moving its revision (a reply's swipe edited to a text of the same length,
// another swipe shown, a message hidden), a message deleted and the rest moved up, and two messages put in each other's place, the path is
// the one a reader that never read the chat reads whole. Every user, chat and message is invented.

import { afterEach, expect, test } from "bun:test";
import { createDbReader } from "../../src/adapter/lumiverse/db";
import type { LvStep } from "../../src/adapter/lumiverse/reads";
import { StandInDb, type Rows } from "../standin/db";

const json = (value: unknown): string => JSON.stringify(value);
const USER = "user-a";

function rows(): Rows {
  return {
    user: [{ id: USER, name: USER, email: "a@example.invalid", username: USER }],
    characters: [{ id: "char-a", name: "Mara", user_id: USER, extensions: "{}" }],
    world_books: [],
    chats: [{ id: "chat-a", character_id: "char-a", user_id: USER, metadata: "{}" }],
    messages: [
      { id: "m1", chat_id: "chat-a", index_in_chat: 0, is_user: 1, name: "Me", content: "Hello.", swipes: json(["Hello."]) },
      { id: "m2", chat_id: "chat-a", index_in_chat: 1, is_user: 0, name: "Mara", content: "Hi there.", swipes: json(["Hi there."]), swipe_dates: json([1700000000]) },
      { id: "m3", chat_id: "chat-a", index_in_chat: 2, is_user: 1, name: "Me", content: "Go on.", swipes: json(["Go on."]) },
      { id: "m4", chat_id: "chat-a", index_in_chat: 3, is_user: 0, name: "Mara", content: "First.", swipe_id: 0, swipes: json(["First.", "Second, longer."]), swipe_dates: json([1700000100, 1700000160]) },
      { id: "m5", chat_id: "chat-a", index_in_chat: 4, is_user: 1, name: "Me", content: "And then?", swipes: json(["And then?"]) },
    ],
    world_book_entries: [],
    personas: [],
    presets: [],
    settings: [],
    message_breakdowns: [],
  };
}

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

test("a path read again after an edit, a swipe, a hide, a delete and a reorder is the path read whole", async () => {
  const db = new StandInDb();
  db.write(rows());
  const reader = () => {
    const r = createDbReader({ path: db.path, user: USER, sleep: async () => undefined, log: () => undefined });
    closing.push(() => r.close());
    return r;
  };
  const kept = reader();
  closing.push(() => db.close());
  const whole = async (): Promise<LvStep[] | null> => await reader().path("chat-a");
  const same = async (): Promise<LvStep[] | null> => {
    const again = await kept.path("chat-a");
    expect(again).toEqual(await whole());
    return again;
  };
  const first = await same();
  // A reply's shown swipe edited to a text of the same length, as Lumiverse edits a reply's swipe: its revision stays.
  db.run("UPDATE messages SET swipes = ?, content = ? WHERE id = 'm2'", json(["Hi THERE."]), "Hi THERE.");
  const edited = await same();
  expect(edited?.[1]?.shown.hash).not.toBe(first?.[1]?.shown.hash);
  // Another swipe of a reply shown, as Lumiverse shows one: its revision stays.
  db.run("UPDATE messages SET swipe_id = 1, content = ? WHERE id = 'm4'", "Second, longer.");
  expect((await same())?.[3]?.swipe).toBe(1);
  // A message hidden: only its `extra` moves.
  db.run("UPDATE messages SET extra = ? WHERE id = 'm3'", json({ hidden: true }));
  expect((await same())?.[2]?.hidden).toBe(true);
  // A message deleted, and those after it moved up.
  db.run("DELETE FROM messages WHERE id = 'm2'");
  db.run("UPDATE messages SET index_in_chat = index_in_chat - 1 WHERE chat_id = 'chat-a' AND index_in_chat > 1");
  expect((await same())?.map((s) => s.id)).toEqual(["m1", "m3", "m4", "m5"]);
  // Two messages put in each other's place.
  db.run("UPDATE messages SET index_in_chat = CASE id WHEN 'm3' THEN 3 ELSE 1 END WHERE id IN ('m3', 'm5')");
  expect((await same())?.map((s) => s.id)).toEqual(["m1", "m5", "m4", "m3"]);
});

test("cold-start single-pass path handles empty extra, hidden, spindle_role system, invalid extra, and swipes identically to warm incremental reads", async () => {
  const db = new StandInDb();
  closing.push(() => db.close());
  const base = rows();
  base.messages = [
    { id: "m1", chat_id: "chat-a", index_in_chat: 0, is_user: 1, name: "Me", content: "Hello.", swipes: json(["Hello."]), extra: "{}" },
    { id: "m2", chat_id: "chat-a", index_in_chat: 1, is_user: 0, name: "Sys", content: "Notice.", swipes: json(["Notice."]), extra: json({ spindle_role: "system" }) },
    { id: "m3", chat_id: "chat-a", index_in_chat: 2, is_user: 0, name: "Mara", content: "Hidden reply.", swipes: json(["Hidden reply."]), extra: json({ hidden: true }) },
    { id: "m4", chat_id: "chat-a", index_in_chat: 3, is_user: 0, name: "Mara", content: "Empty extra.", swipes: json(["A", "B"]), swipe_id: 1, swipe_dates: json([100, 200]), extra: "" },
    { id: "m5", chat_id: "chat-a", index_in_chat: 4, is_user: 0, name: "Mara", content: "Malformed extra.", swipes: json(["Malformed extra."]), extra: "{broken" },
  ];
  db.write(base);

  const r1 = createDbReader({ path: db.path, user: USER, sleep: async () => undefined, log: () => undefined });
  closing.push(() => r1.close());
  const cold = await r1.path("chat-a");
  expect(cold?.map((s) => ({ id: s.id, role: s.role, hidden: s.hidden, swipe: s.swipe, swipes: s.swipes, date: s.shown.date }))).toEqual([
    { id: "m1", role: "user", hidden: false, swipe: 0, swipes: 1, date: null },
    { id: "m2", role: "system", hidden: false, swipe: 0, swipes: 1, date: null },
    { id: "m3", role: "assistant", hidden: true, swipe: 0, swipes: 1, date: null },
    { id: "m4", role: "assistant", hidden: false, swipe: 1, swipes: 2, date: 200 },
    { id: "m5", role: "assistant", hidden: false, swipe: 0, swipes: 1, date: null },
  ]);

  // Mutate one message so the warm reader takes the incremental Q.pathMarks + Q.pathOf path,
  // and verify it matches a brand-new cold reader identically.
  db.run("UPDATE messages SET extra = ? WHERE id = 'm1'", json({ hidden: true }));
  const warm = await r1.path("chat-a");
  const r2 = createDbReader({ path: db.path, user: USER, sleep: async () => undefined, log: () => undefined });
  closing.push(() => r2.close());
  const coldAfter = await r2.path("chat-a");
  expect(warm).toEqual(coldAfter);
  expect(warm?.[0]?.hidden).toBe(true);
});

test("warm path reuses cached LvStep instances across unrelated PRAGMA data_version bumps and still catches mutations", async () => {
  const db = new StandInDb();
  closing.push(() => db.close());
  const base = rows();
  // Include a large `extra` payload and revision > 1 so `revision` sits past overflow pages in SQLite.
  base.messages = [
    { id: "m1", chat_id: "chat-a", index_in_chat: 0, is_user: 1, name: "Me", content: "Hello.", swipes: json(["Hello."]), extra: json({ pad: "x".repeat(32_000) }), revision: 3 },
    { id: "m2", chat_id: "chat-a", index_in_chat: 1, is_user: 0, name: "Mara", content: "Hi there.", swipes: json(["Hi there.", "Alt."]), swipe_id: 1, extra: json({ pad: "y".repeat(32_000) }), revision: 4 },
  ];
  db.write(base);

  const reader = createDbReader({ path: db.path, user: USER, sleep: async () => undefined, log: () => undefined });
  closing.push(() => reader.close());
  const first = await reader.path("chat-a");
  expect(first?.map((s) => s.revision)).toEqual([3, 4]);

  // Bump PRAGMA data_version via an unrelated table write (settings).
  db.run("INSERT INTO settings (key, value, user_id) VALUES ('unrelated', '1', ?)", USER);
  const afterUnrelated = await reader.path("chat-a");
  expect(afterUnrelated).toEqual(first);
  // Warm fast path reuses the exact cached LvStep objects without rebuilding.
  expect(afterUnrelated?.[0]).toBe(first?.[0]);
  expect(afterUnrelated?.[1]).toBe(first?.[1]);

  // A revision-only mutation (e.g. name change bumping revision without changing content or byte lengths) reloads that step immediately.
  db.run("UPDATE messages SET name = 'Renamed', revision = revision + 1 WHERE id = 'm1'");
  const afterRevisionOnly = await reader.path("chat-a");
  expect(afterRevisionOnly?.[0]?.revision).toBe(4);
  expect(afterRevisionOnly?.[0]).not.toBe(first?.[0]);
  expect(afterRevisionOnly?.[1]).toEqual(first?.[1]);

  // Editing content + revision on m2 reloads m2 (including its new revision) while keeping m1's updated step.
  db.run("UPDATE messages SET content = ?, swipes = ?, revision = 5 WHERE id = 'm2'", "Updated.", json(["Hi there.", "Updated."]));
  const afterEdit = await reader.path("chat-a");
  expect(afterEdit?.[0]?.revision).toBe(4);
  expect(afterEdit?.[1]?.revision).toBe(5);
  expect(afterEdit?.[1]?.shown.hash).not.toBe(first?.[1]?.shown.hash);
});
