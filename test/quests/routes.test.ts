// The quest routes on an invented chat: the journal draws only what the player may see (a quest set to show him nothing is absent, one
// shown by stages shows its name and those stages, a stage called failed shows failed with its reason); the records give all of it,
// a page at a time; one record gives its history. Every name here is made up.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shippedTexts } from "../../src/iface/texts";
import { QUEST_STORE_AREA, recordQuests } from "../../src/quests";
import { questRoutes, questsOps } from "../../src/quests/routes";
import { trailsOf } from "../../src/quests/trail";
import type { JournalAnswer, QuestAnswer, QuestsPage } from "../../src/quests/shapes";
import type { LedgerEvent } from "../../src/shared/ledger";
import { JoinedTurnError, type TurnRow } from "../../src/store";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { STORY_STORE_AREA } from "../../src/story";
import { callRoute } from "../app/call";
import { CHAT, openTable, USER } from "../story/rig";
import { engine, goTo, inventedWorld, play, POV, testStore, tick } from "../store/fixtures";

const folder = mkdtempSync(join(tmpdir(), "rpe-quest-routes-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const GUARD_WARNINGS = (logs: readonly string[]): string[] =>
  logs.filter((m) => m.includes("A fold over the bar ran on RPE's thread") || m.includes("A long fold could not run on a worker thread"));

const writer = (turn: TurnRow) => ({ user: USER, chat: CHAT, turn: turn.id, by: "gm", agent: "gm-1", job: null });

async function open() {
  const t = await openTable({ areas: [QUEST_STORE_AREA] });
  const [journalRoute, listRoute, oneRoute] = questRoutes({ store: t.store, files: () => shippedTexts(), settings: async () => ({}) });
  const turn = await t.begin();
  const ids = await t.writes.run(() =>
    recordQuests(t.store, writer(turn), [
      { op: "open", stand: "a", quest: "a", value: { kind: "quest", name: "The missing ferryman" } },
      { op: "what", quest: "a", value: { objective: "Find the ferryman.", why: "The crossing is shut without him." } },
      { op: "stage", quest: "a", value: { stage: "ask", label: "Ask at the landing", condition: "Wren has spoken to the ferrywoman" } },
      { op: "call", quest: "a", value: { stage: "ask", state: "failed", why: "The ferrywoman will not talk." } },
      { op: "open", stand: "b", quest: "b", value: { kind: "secret", name: "Who sealed the letter", visibility: "secret" } },
      { op: "stage", quest: "b", value: { stage: "seal", label: "Read the seal", condition: "the seal is read" } },
      { op: "stage", quest: "b", value: { stage: "hand", label: "Find the hand", condition: "the hand is found" } },
    ]),
  );
  await t.tie(turn);
  const [a, , , , b] = ids;
  // The invented world has a track of its own, read beside these: the tests look at the quests opened here.
  const journal = async (): Promise<JournalAnswer> => {
    const all: JournalAnswer = await callRoute(journalRoute, { params: { chat: CHAT }, user: USER });
    return { ...all, quests: all.quests.filter((x) => !x.world) };
  };
  const listHandle = listRoute.handle as unknown as (call: { params: { chat: string }; query: Record<string, string | number>; user: string }) => Promise<QuestsPage>;
  const show = async (shown: string | string[] | null) => {
    const next = await t.begin();
    await t.writes.run(() => recordQuests(t.store, writer(next), [{ op: "show", quest: b?.quest ?? "", value: { shown } }]));
    await t.tie(next);
  };
  return { t, journal, journalRoute, listHandle, oneRoute, a: a?.quest ?? "", b: b?.quest ?? "", show };
}

describe("the journal", () => {
  test("draws what the player may see: a secret is absent, shown by stages it is its name and those stages, a failed stage shows failed with its reason", async () => {
    const q = await open();
    const first = await q.journal();
    expect(first.quests.map((x) => x.name)).toEqual(["The missing ferryman"]);
    expect(first.quests[0]).toMatchObject({ whole: true, objective: "Find the ferryman.", stages: [{ id: "ask", state: "failed", why: "The ferrywoman will not talk." }] });
    await q.show(["seal"]);
    const part = (await q.journal()).quests.find((x) => x.name === "Who sealed the letter");
    expect(part).toMatchObject({ whole: false, objective: null, stages: [{ id: "seal", label: "Read the seal" }] });
    expect(part?.stages.length).toBe(1);
    await q.show("none");
    expect((await q.journal()).quests.map((x) => x.name)).toEqual(["The missing ferryman"]);
    await q.show("all");
    expect((await q.journal()).quests.map((x) => x.name)).toEqual(["The missing ferryman", "Who sealed the letter"]);
  });
});

describe("the records", () => {
  test("give all of it a page at a time, and one in full with its history", async () => {
    const q = await open();
    const first = await q.listHandle({ params: { chat: CHAT }, query: { limit: 1 }, user: USER });
    expect(first.items.length).toBe(1);
    expect(first.next).not.toBeNull();
    const rest = await q.listHandle({ params: { chat: CHAT }, query: { limit: 50, after: first.next ?? "" }, user: USER });
    const mine = [...first.items, ...rest.items].filter((x) => !x.world);
    expect(mine.map((x) => [x.name, x.open])).toEqual([
      ["The missing ferryman", true],
      ["Who sealed the letter", true],
    ]);
    expect(mine[1]).toMatchObject({ visibility: "secret", stages: [{ id: "seal" }, { id: "hand" }] });
    expect(rest.next).toBeNull();
    const one: QuestAnswer = await callRoute(q.oneRoute, { params: { chat: CHAT, quest: "the missing ferryman" }, user: USER });
    expect(one.quest.id).toBe(q.a);
    expect(one.history.map((h) => h.op)).toEqual(["open", "what", "stage"]);
    await expect(callRoute(q.oneRoute, { params: { chat: CHAT, quest: "nobody" }, user: USER })).rejects.toMatchObject({ status: 404 });
  });
});

describe("a quest the world defines", () => {
  test("shows a stage it was moved past with how it ended and why, from the move's own change, and is closed as its end stage ended it", async () => {
    const q = await open();
    const asked = await q.listHandle({ params: { chat: CHAT }, query: { limit: 50 }, user: USER });
    // Not moved yet: no stage has a state, and the quest is open.
    expect(asked.items.find((x) => x.id === "errand")).toMatchObject({ open: true, closed: null, stages: [{ id: "asked", state: null, why: null, current: true }, { id: "done", state: null, current: false }] });
    const turn = await q.t.begin();
    await q.t.writes.run(() => q.t.s.addChanges(turn.id, engine({ type: "stage", track: "errand", from: "asked", to: "done", why: "The letter reached the warden's hand." } as LedgerEvent)));
    await q.t.tie(turn);
    const moved = (await q.listHandle({ params: { chat: CHAT }, query: { limit: 50 }, user: USER })).items.find((x) => x.id === "errand");
    expect(moved?.stages).toMatchObject([
      { id: "asked", state: "met", why: "The letter reached the warden's hand.", current: false },
      { id: "done", state: null, why: null, current: true },
    ]);
    expect(moved).toMatchObject({ open: false, closed: { outcome: "met", why: "The letter reached the warden's hand." } });
    // The journal draws it the same way, and the record's history lists the move.
    const journal: JournalAnswer = await callRoute(q.journalRoute, { params: { chat: CHAT }, user: USER });
    expect(journal.quests.find((x) => x.id === "errand")?.stages[0]).toMatchObject({ state: "met", why: "The letter reached the warden's hand." });
    const one: QuestAnswer = await callRoute(q.oneRoute, { params: { chat: CHAT, quest: "errand" }, user: USER });
    expect(one.history).toMatchObject([{ op: "stage", value: { from: "asked", to: "done", state: "met", why: "The letter reached the warden's hand." } }]);
  });
});

describe("off-thread quest trails and routes", () => {
  /** Invented world with a 10-stage courier track so placed stage moves span > statesPerChat turns. */
  function longTrackWorld() {
    const base = inventedWorld();
    const stages: Record<string, { label: string; next: { to: string; when: string }[] }> = {};
    for (let i = 0; i <= 10; i++) {
      stages[`s${i}`] = { label: `Leg ${i}`, next: i < 10 ? [{ to: `s${i + 1}`, when: "false" }] : [] };
    }
    return {
      ...base,
      tracks: {
        ...base.tracks,
        dispatch: { id: "dispatch", kind: "quest" as const, label: "The ten-stage courier run", owner: POV, start: "s0", visibility: "public" as const, stages },
      },
    };
  }

  test("journal, list, and quest offload cold/long placed track trails past statesPerChat without thrashing or warnings, preserve filtered single-quest parity, and keep errors unmasked", async () => {
    const file = join(folder, "long-quests.db");
    const jobs: FoldJob[] = [];
    const logs: string[] = [];
    let clock = 5_000;
    const away = {
      path: file,
      run: async (brief: StoreBrief, job: FoldJob) => {
        jobs.push(job);
        return foldAway({ brief, job }, [STORY_STORE_AREA, QUEST_STORE_AREA]);
      },
    };
    const world = longTrackWorld();
    const { store, s, revision } = testStore({
      db: file,
      world,
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA],
      away,
      workerFoldAt: 2,
      statesPerChat: 4,
      snapshotEvery: 1_000,
      turnStatesKept: 0,
      now: () => (clock += 100),
      log: (message) => logs.push(message),
    });
    try {
      s.putWorld(revision, world);
      s.createChat({ id: CHAT, world: world.id, revision });

      // 11 turns (> 2x statesPerChat = 4), each crossing workerFoldAt = 2, with placed job stage writes landing before turns 2..11.
      const turns: string[] = [];
      for (let i = 0; i < 11; i++) {
        if (i > 0) s.endJob(`dispatch-job-${i}`);
        const t = play(s, CHAT, `m-${i}`, `Courier leg ${i}.`, i + 1, engine(tick(5), tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
        turns.push(t.id);
        if (i < 10) {
          s.addChanges(t.id, [
            {
              lane: "engine",
              op: "stage",
              value: { type: "stage", track: "dispatch", from: `s${i}`, to: `s${i + 1}`, why: `Cleared leg ${i}.` },
              job: `dispatch-job-${i + 1}`,
            },
          ]);
        }
      }
      // Also move `errand` and open a story quest so filtered single-quest/page lookups are cross-checked against full journal/trails!
      s.addChanges(turns[2]!, engine({ type: "stage", track: "errand", from: "asked", to: "done", why: "Handed over at dusk." } as LedgerEvent));
      recordQuests(store, { user: USER, chat: CHAT, turn: turns[3]!, by: "gm", agent: "gm-1", job: null }, [
        { op: "open", stand: "story-q", quest: "story-q", value: { kind: "quest", name: "The broken lantern" } },
      ]);

      // Head turn (turn 12) after all placed stage moves.
      const head = play(s, CHAT, "m-head", "Reached the gate.", 12, engine(tick(5), tick(5), tick(5)));
      const headNode = s.turn(head.id)!.node!;
      const ops = questsOps({ store, files: () => shippedTexts(), settings: async () => ({}) });

      // 1. Cold `journal` across 10 placed track moves (> statesPerChat = 4):
      store.dropCaches();
      jobs.length = 0;
      logs.length = 0;
      const journal = await ops.journal(USER, CHAT, null);
      const qJournal = journal.quests.find((q) => q.id === "dispatch");
      expect(qJournal?.stages.filter((st) => st.state === "met")).toHaveLength(10);
      expect(qJournal?.stages[0]).toMatchObject({ id: "s0", state: "met", why: "Cleared leg 0." });
      expect(qJournal?.stages[9]).toMatchObject({ id: "s9", state: "met", why: "Cleared leg 9." });
      // Head node folded AT MOST once (no eviction/refold thrashing of headState!) and bounded total worker jobs.
      expect(jobs.filter((j) => "node" in j && j.node === headNode).length).toBeLessThanOrEqual(1);
      expect(jobs.length).toBeGreaterThan(0);
      expect(jobs.length).toBeLessThanOrEqual(12);
      expect(GUARD_WARNINGS(logs)).toEqual([]);

      // 2. Cold `list` (paged) and `quest` (single world quest + single story quest without duplicate headState fold):
      store.dropCaches();
      jobs.length = 0;
      logs.length = 0;
      const page1 = await ops.list(USER, CHAT, { limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.next).not.toBeNull();
      const page2 = await ops.list(USER, CHAT, { after: page1.next ?? undefined, limit: 10 });
      const listed = [...page1.items, ...page2.items];
      const dispatchRow = listed.find((q) => q.id === "dispatch");
      const errandRow = listed.find((q) => q.id === "errand");
      const storyRow = listed.find((q) => q.name === "The broken lantern");
      expect(dispatchRow).toMatchObject({ open: false, closed: { outcome: "met", why: "Cleared leg 9." } });
      expect(errandRow).toMatchObject({ open: false, closed: { outcome: "met", why: "Handed over at dusk." } });
      expect(storyRow).toMatchObject({ open: true, world: false });
      expect(GUARD_WARNINGS(logs)).toEqual([]);

      store.dropCaches();
      jobs.length = 0;
      logs.length = 0;
      const one = await ops.quest(USER, CHAT, "dispatch");
      expect(one.quest).toEqual(dispatchRow!);
      expect(one.history).toHaveLength(10);
      expect(one.history[0]).toMatchObject({ op: "stage", value: { from: "s0", to: "s1", state: "met", why: "Cleared leg 0." } });
      expect(one.history[9]).toMatchObject({ op: "stage", value: { from: "s9", to: "s10", state: "met", why: "Cleared leg 9." } });
      // `quest` must fold headNode at most ONCE (no second unguarded headState call!).
      expect(jobs.filter((j) => "node" in j && j.node === headNode).length).toBeLessThanOrEqual(1);
      expect(GUARD_WARNINGS(logs)).toEqual([]);

      // Single-quest lookup by name on the other world track and on the story quest matches paged list & journal identically!
      const errandOne = await ops.quest(USER, CHAT, "The sealed letter");
      expect(errandOne.quest).toEqual(errandRow!);
      expect(errandOne.history).toMatchObject([{ op: "stage", value: { from: "asked", to: "done", state: "met", why: "Handed over at dusk." } }]);
      const storyOne = await ops.quest(USER, CHAT, "The broken lantern");
      expect(storyOne.quest).toEqual(storyRow!);
      expect(storyOne.history.map((h) => h.op)).toEqual(["open"]);

      // 3. Repeated read returns identical answer with 0 guard warnings.
      const oneAgain = await ops.quest(USER, CHAT, "dispatch");
      expect(oneAgain).toEqual(one);
      expect(GUARD_WARNINGS(logs)).toEqual([]);

      // 4. Direct guarded `trailsOf` via local closure matches `ops.quest` history with 0 guard warnings.
      store.dropCaches();
      jobs.length = 0;
      logs.length = 0;
      const nowTracks = (await store.afar(() => s.headState(CHAT))).state.world.tracks;
      const missed = new Map<string, Set<number>>();
      const trails = await store.afar(() => trailsOf(s, store.env, CHAT, null, world.tracks, nowTracks, missed));
      expect(trails.dispatch).toHaveLength(10);
      expect(trails.errand).toHaveLength(1);
      expect(GUARD_WARNINGS(logs)).toEqual([]);

      // 5. Errors are preserved unmasked (`no_turn` 404, `quest_gone` 409, `no_quest` 404, `JoinedTurnError`).
      await expect(ops.journal(USER, CHAT, "turn-missing")).rejects.toMatchObject({ status: 404 });
      await expect(ops.list(USER, CHAT, { after: "quest-missing", limit: 10 })).rejects.toMatchObject({ status: 409 });
      await expect(ops.quest(USER, CHAT, "quest-missing")).rejects.toMatchObject({ status: 404 });
      const joined = s.beginTurn({ chat: CHAT, kind: "continue", on: head.node });
      s.joinTurn(joined.id, head.id);
      await expect(ops.journal(USER, CHAT, joined.id)).rejects.toBeInstanceOf(JoinedTurnError);
    } finally {
      store.close();
    }
  });

  test("invalidates standingAt's held head state when a concurrent write lands mid-read", async () => {
    const file = join(folder, "quest-concurrent-invalidation.db");
    let onJob: ((job: FoldJob) => void) | null = null;
    const logs: string[] = [];
    let clock = 8_000;
    const away = {
      path: file,
      run: async (brief: StoreBrief, job: FoldJob) => {
        const done = foldAway({ brief, job }, [STORY_STORE_AREA, QUEST_STORE_AREA]);
        onJob?.(job);
        return done;
      },
    };
    const world = longTrackWorld();
    const { store, s, revision } = testStore({
      db: file,
      world,
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA],
      away,
      workerFoldAt: 2,
      statesPerChat: 4,
      snapshotEvery: 1_000,
      turnStatesKept: 0,
      now: () => (clock += 100),
      log: (message) => logs.push(message),
    });
    try {
      s.putWorld(revision, world);
      s.createChat({ id: CHAT, world: world.id, revision });

      const t1 = play(s, CHAT, "m-1", "Leg 0.", 1, engine(tick(5), tick(5), tick(5)));
      s.addChanges(t1.id, [{ lane: "engine", op: "stage", value: { type: "stage", track: "dispatch", from: "s0", to: "s1", why: "First leg." }, job: "j-1" }]);
      s.endJob("j-1");
      const t2 = play(s, CHAT, "m-2", "Leg 1.", 2, engine(tick(5), tick(5), tick(5)));
      // The projected head no longer warms the authoritative write cache.
      play(s, CHAT, "m-3", "Leg 2.", 3, engine(tick(5), tick(5), tick(5)));
      const t2Node = s.turn(t2.id)!.node!;
      const ops = questsOps({ store, files: () => shippedTexts(), settings: async () => ({}) });

      // While `standingAt` folds t2 (for the placed trail, AFTER t3 was already folded as heldHead), concurrently advance `errand`
      // at head via an owner write. `stateKey` changes -> `standingAt` must invalidate `heldHead` and reflect `errand` at `done`!
      store.dropCaches();
      logs.length = 0;
      // The concurrent writer prewarms its validation fold as in production.
      await store.afar(() => s.headState(CHAT));
      let mutated = false;
      onJob = (job) => {
        if (!mutated && "node" in job && job.node === t2Node) {
          mutated = true;
          s.addOwnerChanges(CHAT, [
            { lane: "engine", op: "stage", value: { type: "stage", track: "errand", from: "asked", to: "done", why: "Concurrent finish." }, by: "player", source: "player" },
          ]);
        }
      };

      const journal = await ops.journal(USER, CHAT, null);
      expect(mutated).toBe(true);
      const errand = journal.quests.find((q) => q.id === "errand");
      expect(errand?.stages.find((st) => st.id === "done")?.current).toBe(true);
      expect(GUARD_WARNINGS(logs)).toEqual([]);
    } finally {
      store.close();
    }
  });
});
