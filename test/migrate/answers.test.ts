// A chat today's build left paused on a keep-or-discard question, answered from RPE: the answer is kept, the held turns take
// what today's fold now applies there (or today's build holds it while a reply is under way), and the next run reads the
// chat with the answer given.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { openRpePostgres } from "../../src/app";
import { createRegistry } from "../../src/engine/registry-impl";
import { answerPaused } from "../../src/migrate/answers";
import { migrate } from "../../src/migrate/migrate";
import { answersOf, importedTurns } from "../../src/migrate/tables";
import { ALL_PACKS } from "../../src/packs/index";
import { openStore } from "../../src/store";
import { CAST_STORE_AREA } from "../../src/cast";
import { STORY_STORE_AREA } from "../../src/story";
import { buildFixture, CHAT, STRAY, USER, type Fixture } from "./fixture";
import { TREE as tree } from "./tree";

describe("a paused chat answered from RPE", () => {
  let fixture: Fixture;
  let data: string;

  beforeAll(async () => {
    fixture = await buildFixture("operator");
    await rm(join(fixture.userFolder, STRAY));
    data = join(fixture.root, "rpe-data");
    const run = await migrate(fixture.sources, { data, env: fixture.named, tree, now: () => new Date("2026-11-14T09:00:00.000Z") });
    expect(run.ran).toBe(true);
    expect(run.report.chats.find((c) => c.chatId === CHAT.classic)?.waiting.questions).toBe(1);
  });

  afterAll(async () => {
    await fixture.remove();
  });

  test("keep is kept, lands on the imported turns or is held while a reply is under way, and the next run reads it as today's build would", async () => {
    let held = false;
    const runtime = await openRpePostgres({ dataDir: data });
    const db = runtime.db;
    try {
      const registry = createRegistry(ALL_PACKS);
      const store = openStore({ db, registry, worlds: () => undefined, areas: [CAST_STORE_AREA, STORY_STORE_AREA] });
      const done = await answerPaused({ db, s: store.user(USER), registry, sources: fixture.sources, chat: CHAT.classic, choice: "keep", now: 1, write: async (work) => await db.tx(async (tx) => await work(tx)) });
      expect(done.answer.choice).toBe("keep");
      const first = await answersOf(db, USER);
      expect(first).toEqual([{ chat: CHAT.classic, message: done.answer.message, choice: "keep", at: 1 }]);
      held = done.held;
      // An answer is given once: the other answer to the same question is refused, says what was chosen, and lays nothing on.
      const lay = async () => {
        let total = 0;
        for (const t of await importedTurns(db, USER, CHAT.classic)) {
          total += (await store.user(USER).changes(t.turn)).length;
        }
        return total;
      };
      const laid = await lay();
      await expect(answerPaused({ db, s: store.user(USER), registry, sources: fixture.sources, chat: CHAT.classic, choice: "discard", now: 2, write: async (work) => await db.tx(async (tx) => await work(tx)) })).rejects.toThrow(/answered this question already: you chose Keep/);
      expect(await lay()).toBe(laid);
      expect(await answersOf(db, USER)).toEqual(first);
      store.close();
    } finally {
      await runtime.close();
    }
    const again = await migrate(fixture.sources, { data, env: fixture.named, tree, rehearse: true, now: () => new Date("2026-11-14T10:00:00.000Z") });
    expect(again.report.chats.find((c) => c.chatId === CHAT.classic)?.waiting.questions).toBe(held ? 1 : 0);
  });
});
