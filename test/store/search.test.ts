// The state search on PostgreSQL (plan §4.7, §6.8, 4.1.1.3 W2): a thing found by any word said
// of it via `store_search_word` projections and `stateScan`, matching identically across turns,
// swipes, deletes, and in-progress turns.

import { describe, expect, test } from "bun:test";
import { stateScan } from "../../src/iface/search";
import { factStore } from "../../src/store/facts";
import { STORE_OPS, type ChangeInput } from "../../src/store/types";
import { engine, goTo, hashOf, make, play, POV, shown, testStore, type TestStore } from "./fixtures";

const fact = (about: string, key: string, value: string): ChangeInput => ({
  lane: "engine",
  ...factStore.change({ about, key, value }),
  by: "gm",
  source: "prose",
});
const note = (at: string, text: string): ChangeInput => ({
  lane: "engine",
  op: STORE_OPS.note,
  value: { at, text },
  by: "gm",
  source: "prose",
});

const names = async (ts: TestStore, words: string, chat = "c"): Promise<string[]> => {
  await ts.store.projections.settled();
  const hits = await ts.s.projections.searchEntities(chat, { query: words, omitQuests: true });
  return hits.map((h) => h.ref);
};

describe("the state search on PostgreSQL", () => {
  test("a thing is found by a word in one of its facts, a note on it, its kind, and by its names first", async () => {
    const ts = await testStore();
    try {
      await ts.s.createChat({ id: "c", revision: ts.revision });
      await play(ts.s, "c", "m1", "Bram pours.", 1, [
        fact("entity:bram", "feud", "he owes the miller for barley"),
        note("entity:odile", "hums while she works"),
        fact("place:cellar", "smell", "damp straw"),
      ]);
      expect(await names(ts, "barley")).toEqual(["entity:bram"]);
      expect(await names(ts, "hums")).toEqual(["entity:odile"]);
      expect(await names(ts, "straw")).toEqual(["place:cellar"]);
      expect((await names(ts, "cask of cider"))[0]).toBe("entity:cask");
      expect(await names(ts, "grey cloak")).toEqual(["entity:cloak"]);

      const head = (await ts.s.headState("c")).state;
      const projHits = await ts.s.projections.searchEntities("c", { query: "wren coin", omitQuests: true });
      expect(projHits.map((f) => [f.ref, f.score])).toEqual([
        ["entity:acct_wren", 4],
        ["entity:purse", 2],
        ["entity:wren", 2],
      ]);
      // Parity with in-memory `stateScan`.
      expect(stateScan.search(head, ts.store.env, "wren coin", { limit: 10 }).map((h) => h.ref)).toEqual([
        "entity:acct_wren",
        "entity:purse",
        "entity:wren",
      ]);
      expect(projHits.map(({ score: _score, ...rest }) => rest)).toEqual(
        stateScan.search(head, ts.store.env, "wren coin", { limit: 10 }),
      );
    } finally {
      await ts.close();
    }
  });

  test("the PostgreSQL search index follows the head after a turn, a swipe, and a delete", async () => {
    const ts = await testStore();
    try {
      const { s } = ts;
      await s.createChat({ id: "c", revision: ts.revision });
      const t1 = await play(s, "c", "m1", "Bram pours.", 1, engine(make("lantern", "Lantern", POV)));
      expect(await names(ts, "lantern")).toEqual(["entity:lantern"]);

      // Turn 2: add a fact on the lantern.
      await play(s, "c", "m2", "She trims it.", 2, [fact("entity:lantern", "wick", "newly trimmed")]);
      expect(await names(ts, "trimmed")).toEqual(["entity:lantern"]);

      // Swipe turn 2 with no such fact, making a candle instead.
      const swipe = await s.beginTurn({ chat: "c", kind: "swipe", on: t1.node });
      await s.addChanges(swipe.id, engine(make("candle", "Candle", POV)));
      await s.tieTurn(swipe.id, { message: "m2", hash: hashOf("She puts it out."), date: 3 });
      await s.sync("c", shown(["u1", "go"], ["m1", "Bram pours.", 1], ["u2", "light"], ["m2", "She puts it out.", 3]));
      expect(await names(ts, "trimmed")).toEqual([]);
      expect(await names(ts, "candle")).toEqual(["entity:candle"]);

      // Delete the second exchange: candle is gone, lantern remains.
      await s.sync("c", shown(["u1", "go"], ["m1", "Bram pours.", 1]));
      expect(await names(ts, "candle")).toEqual([]);
      expect(await names(ts, "lantern")).toEqual(["entity:lantern"]);
    } finally {
      await ts.close();
    }
  });

  test("in-memory stateScan immediately finds changes recorded on an open turn", async () => {
    const ts = await testStore();
    try {
      await ts.s.createChat({ id: "c", revision: ts.revision });
      await play(ts.s, "c", "m1", "Bram pours.", 1, engine(goTo(POV, "cellar")));
      expect(await names(ts, "barley")).toEqual([]);
      const t = await ts.s.beginTurn({ chat: "c", kind: "normal" });
      const { state } = await ts.s.addChanges(t.id, [fact("entity:bram", "feud", "owes for barley")]);
      expect(stateScan.search(state, ts.store.env, "barley", { limit: 10 }).map((f) => f.ref)).toEqual(["entity:bram"]);
      expect(hashOf("never")).not.toBe(hashOf("seen"));
    } finally {
      await ts.close();
    }
  });
});
