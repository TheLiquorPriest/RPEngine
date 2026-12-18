// Value history (`src/store/history.ts`): order, fact settlement, placed job and owner writes, branches, open turns, swipes,
// joined-turn errors, offloaded folding past `workerFoldAt` and `statesPerChat` without thrashing, minimal per-read
// projections, and invalidation when a turn's state or mark changes concurrently. Every name is invented.

import { describe, expect, spyOn, test } from "bun:test";
import { JoinedTurnError, type ChangeInput } from "../../src/store";
import { type OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { type ValueAsked, valueHistories } from "../../src/store/history";
import { STORE_OPS } from "../../src/store/types";
import { engine, goTo, play, POV, shown, testStore, tick } from "./fixtures";

const valueWrite = (key: string, value: string, extra: Partial<ChangeInput> = {}): ChangeInput => ({
  lane: "engine",
  op: STORE_OPS.value,
  value: { at: "world", key, value },
  ...extra,
});

const factWrite = (id: string, about: string, key: string, value: string, extra: Partial<ChangeInput> = {}): ChangeInput => ({
  lane: "story",
  op: STORE_OPS.fact,
  value: { id, about, key, value },
  ...extra,
});

describe("valueHistories semantics", () => {
  test("preserves order, fact settlement, placed jobs and owner writes, trailing owner writes, branches, open turns, swipes, and joined errors", async () => {
    let clock = 1_000;
    const ts = await testStore({ now: () => (clock += 100) });
    const { store, s, world, revision } = ts;
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });

      // Turn 1: a fact on `world` key `weather_vane` plus a job change recorded on turn 1 (placed later when the job ends).
      const t1 = await play(s, "c", "m1", "Dusk over the pier.", 1, [
        factWrite("fact-1", "world", "weather_vane", "rusty east", { by: "keeper", source: "prose" }),
        valueWrite("weather_vane", "from-job-1", { job: "job-1", by: "clerk", source: "gm" }),
      ]);
      // Turn 2: an approximate value write (must NOT settle the fact) plus a non-exact write.
      const t2 = await play(s, "c", "m2", "Wind picks up.", 2, [
        valueWrite("weather_vane", "mostly north", { precision: "approximate", by: "gm", source: "gm" }),
      ]);
      // End job-1 now so its change lands placed before turn 3!
      await s.endJob("job-1");
      // Turn 3: exact value write settles the fact from turn 1.
      const t3 = await play(s, "c", "m3", "The vane snaps west.", 3, [
        valueWrite("weather_vane", "west", { precision: "exact", by: "gm", source: "gm" }),
      ]);
      // Owner edit made between turn 3 and turn 4 (placed before turn 4).
      await s.addOwnerChanges("c", [valueWrite("weather_vane", "owner-before-t4", { by: "player", source: "player" })]);
      const t4 = await play(s, "c", "m4", "Lanterns lit.", 4, [
        valueWrite("weather_vane", "south", { by: "gm", source: "gm" }),
      ]);
      // Trailing owner edit after the head turn (appears only at head, not when querying up to t4).
      await s.addOwnerChanges("c", [valueWrite("weather_vane", "owner-at-head", { by: "player", source: "player" })]);

      const [headHist] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "weather_vane" }]);
      expect(headHist!.map((w) => [w.turn, w.n, w.kind, w.value, w.applied, w.settledBy])).toEqual([
        [t1.id, 1, "fact", "rusty east", true, t3.id],
        [t2.id, 2, "value", "mostly north", true, null],
        [t3.id, 3, "value", "from-job-1", true, null],
        [t3.id, 3, "value", "west", true, null],
        [t4.id, 4, "value", "owner-before-t4", true, null],
        [t4.id, 4, "value", "south", true, null],
        [null, 5, "value", "owner-at-head", true, null],
      ]);

      // Querying up to t4 omits the trailing owner edit at head.
      const [atT4] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "weather_vane" }], t4.id);
      expect(atT4!.map((w) => [w.turn, w.value])).toEqual([
        [t1.id, "rusty east"],
        [t2.id, "mostly north"],
        [t3.id, "from-job-1"],
        [t3.id, "west"],
        [t4.id, "owner-before-t4"],
        [t4.id, "south"],
      ]);

      // Open turn (not yet tied): includes trailing owner edit placed before it + its own changes at n = 5.
      const open = await s.beginTurn({ chat: "c", kind: "normal", on: t4.node });
      await s.addChanges(open.id, [valueWrite("weather_vane", "open-draft", { by: "gm", source: "gm" })]);
      const [atOpen] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "weather_vane" }], open.id);
      expect(atOpen!.slice(-2).map((w) => [w.turn, w.n, w.value])).toEqual([
        [open.id, 5, "owner-at-head"],
        [open.id, 5, "open-draft"],
      ]);

      // Branch: shares turns 1..3 from source chat "c", then diverges on branch "b".
      await s.branchChat({ id: "b", from: "c", map: { m1: "bm1", m2: "bm2", m3: "bm3" }, at: "m3" });
      await s.sync("b", shown(["bm1", "Dusk over the pier.", 1], ["bm2", "Wind picks up.", 2], ["bm3", "The vane snaps west.", 3]));
      const bt4 = await play(s, "b", "bm4", "Branch wind.", 4, [valueWrite("weather_vane", "branch-north", { by: "gm", source: "gm" })]);
      const [branchHist] = await valueHistories(s, store.env, "b", [{ ref: "world", part: "weather_vane" }]);
      // Branch created after owner edits on source chat "c" carries source turns 1..3 plus source owner edits placed before bt4!
      expect(branchHist!.map((w) => [w.turn, w.n, w.value])).toEqual([
        [t1.id, 1, "rusty east"],
        [t2.id, 2, "mostly north"],
        [t3.id, 3, "from-job-1"],
        [t3.id, 3, "west"],
        [bt4.id, 4, "owner-before-t4"],
        [bt4.id, 4, "owner-at-head"],
        [bt4.id, 4, "branch-north"],
      ]);

      // Swipe on "c": replace m4 with another reply so t4 leaves the path.
      const alt4 = await s.beginTurn({ chat: "c", kind: "swipe", target: "m4", on: t3.node });
      await s.addChanges(alt4.id, [valueWrite("weather_vane", "swiped-calm", { by: "gm", source: "gm" })]);
      const swipedMsg = shown(["m1", "Dusk over the pier.", 1], ["m2", "Wind picks up.", 2], ["m3", "The vane snaps west.", 3], ["m4", "Calm instead.", 4]);
      await s.tieTurn(alt4.id, { message: "m4", hash: swipedMsg[3]!.hash });
      await s.sync("c", swipedMsg);
      const [swipedHist] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "weather_vane" }], alt4.id);
      expect(swipedHist!.map((w) => [w.turn, w.value])).toContainEqual([alt4.id, "swiped-calm"]);
      expect(swipedHist!.some((w) => w.turn === t4.id)).toBe(false);

      // Joined turn error is never masked.
      const j = await s.beginTurn({ chat: "c", kind: "continue", on: alt4.node });
      await s.joinTurn(j.id, alt4.id);
      await expect((async () => await s.foldKey(j.id))()).rejects.toThrow(JoinedTurnError);
    } finally {
      await ts.close();
    }
  });
});

describe("valueHistories offloadFold, minimal projections, and mark invalidation", () => {
  test("cold and repeated reads across more placed-write turns than statesPerChat offload cleanly and keep minimal missed projections", async () => {
    const offloads: OffloadFoldInput[] = [];
    let clock = 10_000;
    const ts = await testStore({
      workerFoldAt: 2,
      statesPerChat: 4,
      snapshotEvery: 1_000,
      turnStatesKept: 0,
      now: () => (clock += 100),
      offloadFold: async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      },
    });
    const { store, s, world, revision } = ts;
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });

      // 14 turns (> 3x statesPerChat = 4), each with 3 engine changes (> workerFoldAt = 2) and an owner write placed before turns 2..14.
      const turns: string[] = [];
      for (let i = 1; i <= 14; i++) {
        if (i > 1) {
          await s.addOwnerChanges("c", [
            valueWrite("tide_mark", `placed-before-${i}`, { by: "player", source: "player" }),
          ]);
        }
        const t = await play(
          s,
          "c",
          `m-${i}`,
          `Harbor turn ${i}.`,
          i,
          engine(tick(5), tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")),
        );
        turns.push(t.id);
      }
      // Also place a failing job change (unlink a nonexistent relation) before turn 15 to verify `applied: false` projection.
      const failJobTurn = turns[0]!;
      await s.addChanges(failJobTurn, [
        { lane: "engine", op: "unlink", value: { type: "unlink", from: "cloak", rel: "worn_by", to: "tam" }, job: "job-fail" },
      ]);
      await s.endJob("job-fail");
      const t15 = await play(s, "c", "m-15", "Harbor turn 15.", 15, engine(tick(5), tick(5), goTo(POV, "cellar")));
      turns.push(t15.id);

      // 1. Cold read across all 13 turns with placed writes on `tide_mark` (13 > statesPerChat = 4):
      store.dropCaches();
      offloads.length = 0;
      const [first] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "tide_mark" }]);
      expect(first).toHaveLength(13);
      expect(first!.map((w) => [w.turn, w.n, w.value, w.applied])).toEqual(
        turns.slice(1, 14).map((id, idx) => [id, idx + 2, `placed-before-${idx + 2}`, true]),
      );
      expect(offloads.length).toBeGreaterThan(0);

      // 2. Repeated read: identical result.
      const [second] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "tide_mark" }]);
      expect(second).toEqual(first);

      // 3. Minimal projection check: `missed` only stores foldKey entries for turns with matching placed writes,
      //    and only retains placed-change ids that failed to apply.
      store.dropCaches();
      const missed = new Map<string, Set<number>>();
      const [worn] = await valueHistories(s, store.env, "c", [{ ref: "entity:cloak", part: "worn_by" }], undefined, missed);
      expect(missed.size).toBe(1);
      expect([...missed.keys()]).toEqual([await s.foldKey(t15.id)]);
      const unappliedOnT15 = worn!.filter((w) => w.turn === t15.id && w.change.job === "job-fail");
      expect(unappliedOnT15).toHaveLength(1);
      expect(unappliedOnT15[0]!.applied).toBe(false);
      expect([...missed.values()][0]!.has(unappliedOnT15[0]!.change.id)).toBe(true);
    } finally {
      await ts.close();
    }
  });

  test("invalidates a turn's cached missed projection when foldKey changes between reads", async () => {
    let clock = 20_000;
    const ts = await testStore({
      workerFoldAt: 2,
      statesPerChat: 4,
      snapshotEvery: 1_000,
      turnStatesKept: 0,
      now: () => (clock += 100),
    });
    const { store, s, world, revision } = ts;
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });

      // Turn 1: link `cloak` worn_by `bram` as the last change on t1 so taking it back removes the link before t2!
      const t1 = await play(s, "c", "m1", "Turn 1.", 1, [
        ...engine(tick(5), tick(5)),
        { lane: "engine", op: "link", value: { type: "link", from: "cloak", rel: "worn_by", to: "bram" } },
      ]);
      // Job-cloak: placed before t2; unlinks `cloak worn_by bram` (valid while t1's link stands!).
      await s.addChanges(t1.id, [
        { lane: "engine", op: "unlink", value: { type: "unlink", from: "cloak", rel: "worn_by", to: "bram" }, job: "job-cloak" },
      ]);
      await s.endJob("job-cloak");
      const t2 = await play(s, "c", "m2", "Turn 2.", 2, engine(tick(5), tick(5), tick(5)));

      const sharedMissed = new Map<string, Set<number>>();
      const foldKeyBefore = await s.foldKey(t2.id);

      const [before] = await valueHistories(s, store.env, "c", [{ ref: "entity:cloak", part: "worn_by" }], undefined, sharedMissed);
      expect(before!.find((w) => w.change.job === "job-cloak")?.applied).toBe(true);

      await s.takeBack(t1.id, 1);
      expect(await s.foldKey(t2.id)).not.toBe(foldKeyBefore);

      const [after] = await valueHistories(s, store.env, "c", [{ ref: "entity:cloak", part: "worn_by" }], undefined, sharedMissed);
      expect(after!.find((w) => w.change.job === "job-cloak")?.applied).toBe(false);
    } finally {
      await ts.close();
    }
  });

  test("fetches foldKey once per turn across multiple placed writes and keeps shared missed complete across different selections", async () => {
    let clock = 30_000;
    const ts = await testStore({ now: () => (clock += 100) });
    const { store, s, world, revision } = ts;
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: "c", revision });

      const t1 = await play(s, "c", "m1", "Turn 1.", 1, engine(tick(5)));
      // Place 3 matching owner writes on `world/tide_mark` plus 2 failing job unlinks on two DIFFERENT targets before turn 2!
      await s.addOwnerChanges("c", [
        valueWrite("tide_mark", "a", { by: "player", source: "player" }),
        valueWrite("tide_mark", "b", { by: "player", source: "player" }),
        valueWrite("tide_mark", "c", { by: "player", source: "player" }),
      ]);
      await s.addChanges(t1.id, [
        { lane: "engine", op: "unlink", value: { type: "unlink", from: "cloak", rel: "worn_by", to: "tam" }, job: "job-miss-1" },
        { lane: "engine", op: "unlink", value: { type: "unlink", from: "satchel", rel: "in", to: "bram" }, job: "job-miss-2" },
      ]);
      await s.endJob("job-miss-1");
      await s.endJob("job-miss-2");
      const t2 = await play(s, "c", "m2", "Turn 2.", 2, engine(tick(5)));

      // 1. Multiple matching placed writes on turn 2 call `foldKey(t2)` AT MOST ONCE (hoisted outside the per-change loop).
      const foldKeySpy = spyOn(s, "foldKey");
      try {
        const [tides] = await valueHistories(s, store.env, "c", [{ ref: "world", part: "tide_mark" }]);
        expect(tides!.map((w) => w.value)).toEqual(["a", "b", "c"]);
        expect(foldKeySpy).toHaveBeenCalledTimes(1);
        expect(foldKeySpy).toHaveBeenCalledWith(t2.id);
      } finally {
        foldKeySpy.mockRestore();
      }

      // 2. A shared `missed` map populated by selection A (`entity:cloak / worn_by`) is complete for selection B (`entity:satchel / in`).
      const sharedMissed = new Map<string, Set<number>>();
      const [firstSel] = await valueHistories(s, store.env, "c", [{ ref: "entity:cloak", part: "worn_by" }], undefined, sharedMissed);
      expect(firstSel!.find((w) => w.change.job === "job-miss-1")?.applied).toBe(false);
      const stateSpy = spyOn(s, "stateAt");
      try {
        const [secondSel] = await valueHistories(s, store.env, "c", [{ ref: "entity:satchel", part: "in" }], undefined, sharedMissed);
        expect(secondSel!.find((w) => w.change.job === "job-miss-2")?.applied).toBe(false);
        expect(stateSpy).not.toHaveBeenCalled();
      } finally {
        stateSpy.mockRestore();
      }
    } finally {
      await ts.close();
    }
  });
});
