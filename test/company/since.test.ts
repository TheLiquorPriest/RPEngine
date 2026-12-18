// What changed, for each head of the company (task 4.6): the views a head's standing session is handed at each stretch. Played on the
// cast's invented chat: a scene opens on the first turn, the GM's stretch begins partway through the second, the third and fourth are
// played without it, and the fifth is the one whose stretch reads what changed. Every name and word here is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, ChatMessage, HistoryRange } from "../../src/shared/host-contracts";
import type { AttachMoment, Scope } from "../../src/shared/host-contracts";
import { guidanceFiles } from "../tree/fixtures";
import { loadGuidance } from "../../src/app/guidance";
import { SINCE_VIEWS } from "../../src/cast/since";
import { type SinceDeps, sinceView } from "../../src/company/since";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { openStore, type TurnRow } from "../../src/store";
import type { OffloadFoldFn, OffloadFoldInput } from "../../src/store/away";
import { foldSteps } from "../../src/store/fold";
import { STORY_STORE_AREA } from "../../src/story";
import { writeStory } from "../../src/story/record";
import { CHAT, openTable, type Table, tokensOf, USER } from "../cast/rig";
import { engine, goTo, play, POV, registry, testStore, tick } from "../store/fixtures";

const GM: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };
const DIRECTOR: AgentRef = { id: "director-1", definition: "director", key: "director" };

let dir = "";
let parts: SinceDeps["parts"] = () => {
  throw new Error("not loaded");
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rpe-company-since-"));
  mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
  for (const part of [...Object.values(SINCE_VIEWS), "turn-result"]) copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", `${part}.md`), join(dir, "files", "defaults", ".prompts", `${part}.md`));
  mkdirSync(join(dir, "files", "chats", "hero", "c1"), { recursive: true });
  mkdirSync(join(dir, "host", "chats", "c1"), { recursive: true });
  writeFileSync(join(dir, "host", "chats", "c1", "chat.json"), JSON.stringify({ character: "hero" }));
  const files = guidanceFiles(dir, "u1");
  const guidance = loadGuidance(files, { user: "u1", chat: "c1", session: "s1" });
  parts = () => guidance;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Played {
  t: Table;
  turns: TurnRow[];
  /** When the GM's stretch on the second turn began. */
  stretchAt: number;
  /** Each turn's reply, by turn, with when it went out. */
  replies: Map<string, { text: string; at: number }>;
}

/**
 * Five turns. The first opens a scene and sends Wren to the cellar; on the second the GM's stretch begins after Bram goes to the market
 * and before Odile goes to the common room; the third and fourth are played without it (Tam goes to the far road; a beat is written);
 * the fifth is open, the player's message sent.
 */
async function played(): Promise<Played> {
  const t = await openTable();
  const replies = new Map<string, { text: string; at: number }>();
  const turns: TurnRow[] = [];
  const tie = async (turn: TurnRow, text: string): Promise<void> => {
    await t.tie(turn, text);
    replies.set(turn.id, { text, at: t.store.now() });
    turns.push(turn);
  };
  const one = await t.begin();
  await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: one.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { title: "Night at the inn", place: "The Common Room", who: ["Wren", "Bram"] } }]));
  await t.writes.run(() => t.s.addChanges(one.id, engine(goTo(POV, "cellar"))));
  await tie(one, "REPLY-ONE Wren takes the cellar stairs.");

  const two = await t.begin();
  await t.writes.run(() => t.s.addChanges(two.id, engine(goTo("bram", "market_square"))));
  const stretchAt = t.store.now();
  await t.writes.run(() => t.s.addChanges(two.id, engine(goTo("odile", "common_room"))));
  await tie(two, "REPLY-TWO Odile comes up from the cellar.");

  const three = await t.begin();
  await t.writes.run(() => t.s.addChanges(three.id, engine(goTo("tam", "far_road"))));
  await tie(three, "REPLY-THREE Tam leaves by the far road.");

  const four = await t.begin();
  await t.beat(four, "BEAT-FOUR Bram counts the till twice.");
  await tie(four, "REPLY-FOUR Bram counts the till.");

  const five = await t.begin();
  turns.push(five);
  return { t, turns, stretchAt, replies };
}

function deps(p: Played, most: number | null = null, read: (range: HistoryRange) => ChatMessage[] = () => []): SinceDeps {
  return {
    store: p.t.store,
    parts,
    sizes: async () => ({ tokens: tokensOf, most, dueItems: 10 }),
    reply: (_user, turn) => p.replies.get(turn) ?? null,
    chat: () => ({ read: async (_scope, range) => read(range) }),
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

const scopeAt = (turn: TurnRow): Scope => ({ user: USER, chat: CHAT, session: "s-1", turn: turn.id });

const stretchFrom = (p: Played): AttachMoment => ({ task: "Rule on the scene.", stretch: { key: "gm", first: false, since: p.turns[1]?.id ?? "", sinceAt: p.stretchAt } });

describe("world:since", () => {
  test("from a stretch: what its own turn recorded after it began, and every turn after; none of what it had seen", async () => {
    const p = await played();
    const now = p.turns[4] as TurnRow;
    const text = (await sinceView(deps(p), scopeAt(now), GM, "world:since", stretchFrom(p))) ?? "";
    expect(text).toContain("since you last worked");
    // Odile's move came after the stretch began; Tam's on a later turn. Bram's came before it, and Wren's on a turn before that.
    expect(text).toContain("Odile");
    expect(text).toContain("Tam");
    expect(text).not.toContain("Bram");
    expect(text).not.toContain("Wren");
    expect(text).toContain(`#### Turn ${p.turns[1]?.id}`);
    expect(text).toContain(`#### Turn ${p.turns[2]?.id}`);
    // Nothing changed in the world on the fourth turn or the fifth so far: they are not listed.
    expect(text).not.toContain(`Turn ${p.turns[3]?.id}`);
    // Read again with nothing new, the text is the same: a session is handed nothing new to cache.
    expect(await sinceView(deps(p), scopeAt(now), GM, "world:since", stretchFrom(p))).toBe(text);
  });

  test("a session's first stretch, and a run that is no stretch, read from the open scene's first turn", async () => {
    const p = await played();
    const now = p.turns[4] as TurnRow;
    for (const moment of [{ task: "x", stretch: { key: "gm", first: true } }, { task: "x" }] satisfies AttachMoment[]) {
      const text = (await sinceView(deps(p), scopeAt(now), GM, "world:since", moment)) ?? "";
      expect(text).toContain("since this scene began");
      for (const name of ["Wren", "Bram", "Odile", "Tam"]) expect(text).toContain(name);
    }
  });

  test("past its size, each older turn is a line with the call that reads it, and nothing is left unsaid", async () => {
    const p = await played();
    const text = (await sinceView(deps(p, 1), scopeAt(p.turns[4] as TurnRow), GM, "world:since", stretchFrom(p))) ?? "";
    expect(text).not.toContain("#### Turn");
    expect(text).toContain(`- Turn ${p.turns[1]?.id}`);
    expect(text).toContain(`- Turn ${p.turns[2]?.id}`);
    expect(text).toContain("world_query");
  });

  test("an agent that plays a character is given none of a head's views", async () => {
    const p = await played();
    for (const ref of Object.keys(SINCE_VIEWS)) expect(await sinceView(deps(p), scopeAt(p.turns[4] as TurnRow), { id: "c-1", definition: "character", plays: "Bram", key: "character:bram" }, ref, stretchFrom(p))).toBeNull();
  });

  test("world:since over a >500-change chain offloads via offloadFold with zero guardLong warnings", async () => {
    const offloads: OffloadFoldInput[] = [];
    const said: string[] = [];
    const ts = await testStore({
      offloadFold: (async (input) => {
        expect("db" in (input as unknown as Record<string, unknown>)).toBe(false);
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      }) satisfies OffloadFoldFn,
      workerFoldAt: 100,
      snapshotEvery: 10_000,
      turnStatesKept: 0,
      log: (message) => said.push(message),
    });
    const { store, s, world, revision } = ts;
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: CHAT, revision });
      let last!: TurnRow;
      // 260 turns x 2 changes = 520 changes (>500) along one chain with no snapshots.
      for (let i = 1; i <= 260; i++) {
        last = await play(s, CHAT, `m-${i}`, `Turn ${i}.`, i, engine(tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
      }
      const prev = (await s.path(CHAT)).at(-2)!.turn!;
      store.dropCaches();
      const text = await sinceView(
        {
          store,
          parts,
          sizes: async () => ({ tokens: tokensOf, most: null, dueItems: 10 }),
          reply: () => null,
          chat: () => null,
          log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
        },
        { user: USER, chat: CHAT, session: "s-long", turn: last.id },
        GM,
        "world:since",
        { task: "Inspect world:since.", stretch: { key: "gm", first: false, since: prev, sinceAt: 0 } },
      );
      expect(text).toBeString();
      expect(text).toContain(last.id);
      expect(offloads.length).toBeGreaterThan(0);
      expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
    } finally {
      await ts.close();
    }
  }, 30_000);

  test("cold snapshot-backed world:since, story:since, and turn:since match baseline with and without offloadFold", async () => {
    const offloads: OffloadFoldInput[] = [];
    const said: string[] = [];
    const ts = await testStore({
      offloadFold: (async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      }) satisfies OffloadFoldFn,
      // High bar so 2-change delta after snapshot is strictly below workerFoldAt (merely cold, not over-bar).
      workerFoldAt: 500,
      snapshotEvery: 5,
      turnStatesKept: 0,
      log: (message) => said.push(message),
    });
    const { store, s, world, revision } = ts;
    const noWorker = openStore({
      db: ts.pg!.db,
      registry: registry(),
      worlds: (rev) => ts.worlds.get(rev),
      areas: [STORY_STORE_AREA],
      workerFoldAt: 500,
      snapshotEvery: 5,
      turnStatesKept: 0,
    });
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: CHAT, revision });
      const turns: TurnRow[] = [];
      for (let i = 1; i <= 6; i++) {
        const t = await play(s, CHAT, `mc-${i}`, `Cold turn ${i}.`, i, engine(tick(30), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")));
        turns.push(t);
      }
      // Persist the snapshot at turn 5 so turn 6 is 1 step (2 changes <= 500) past a stored snapshot.
      await s.stateAt(turns[4]!.id);
      await s.storeHeld();
      await writeStory(store, { user: USER, chat: CHAT, turn: turns[5]!.id, by: "author", agent: "author-1", job: null }, [
        { part: "beat", item: null, value: { text: "BEAT-COLD Lantern lit in the cellar." } },
      ]);
      const replies = new Map([[turns[5]!.id, { text: "REPLY-COLD Lantern flickered.", at: 100 }]]);
      const makeDeps = (st: typeof store): SinceDeps => ({
        store: st,
        parts,
        sizes: async () => ({ tokens: tokensOf, most: null, dueItems: 10 }),
        reply: (_u, turn) => replies.get(turn) ?? null,
        chat: () => null,
        log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      });
      const scope: Scope = { user: USER, chat: CHAT, session: "s-cold", turn: turns[5]!.id };
      const moment: AttachMoment = { task: "Check cold since.", stretch: { key: "gm", first: false, since: turns[4]!.id, sinceAt: 0 } };

      for (const ref of ["world:since", "story:since", "turn:since"] as const) {
        store.dropCaches();
        offloads.length = 0;
        said.length = 0;
        const guarded = await sinceView(makeDeps(store), scope, GM, ref, moment);
        const baseline = await sinceView(makeDeps(noWorker), scope, GM, ref, moment);
        expect(guarded).toBe(baseline);
        expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
      }
    } finally {
      noWorker.close();
      await ts.close();
    }
  });

  test("small-cache long world:since preserves every turn's span and order without whole-walk thrash", async () => {
    const offloads: OffloadFoldInput[] = [];
    const said: string[] = [];
    const ts = await testStore({
      offloadFold: (async (input) => {
        offloads.push(input);
        const res = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        return { ...res, snapshots: [] };
      }) satisfies OffloadFoldFn,
      workerFoldAt: 3,
      snapshotEvery: 10_000,
      statesPerChat: 2,
      turnStatesKept: 0,
      log: (message) => said.push(message),
    });
    const { store, s, world, revision } = ts;
    const noWorker = openStore({
      db: ts.pg!.db,
      registry: registry(),
      worlds: (rev) => ts.worlds.get(rev),
      areas: [STORY_STORE_AREA],
      workerFoldAt: 3,
      snapshotEvery: 10_000,
      statesPerChat: 2,
      turnStatesKept: 0,
    });
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: CHAT, revision });
      const turns: TurnRow[] = [];
      // 24 turns >> statesPerChat (2), each with 4 changes (> workerFoldAt 3) and clock movement.
      for (let i = 1; i <= 24; i++) {
        const t = await play(
          s,
          CHAT,
          `ms-${i}`,
          `Long turn ${i}.`,
          i,
          engine(tick(15), tick(15), goTo(POV, i % 2 === 0 ? "common_room" : "cellar"), goTo("bram", i % 2 === 0 ? "cellar" : "market_square")),
        );
        turns.push(t);
      }
      const makeDeps = (st: typeof store): SinceDeps => ({
        store: st,
        parts,
        sizes: async () => ({ tokens: tokensOf, most: null, dueItems: 10 }),
        reply: () => null,
        chat: () => null,
        log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      });
      const scope: Scope = { user: USER, chat: CHAT, session: "s-small", turn: turns[23]!.id };
      const moment: AttachMoment = { task: "Long since.", stretch: { key: "gm", first: false, since: turns[0]!.id, sinceAt: 0 } };

      store.dropCaches();
      offloads.length = 0;
      said.length = 0;
      const first = (await sinceView(makeDeps(store), scope, GM, "world:since", moment)) ?? "";
      const baseline = (await sinceView(makeDeps(noWorker), scope, GM, "world:since", moment)) ?? "";
      expect(first).toBe(baseline);
      // Every turn appears once in strict oldest-first order.
      let cursor = -1;
      for (const t of turns) {
        const idx = first.indexOf(`#### Turn ${t.id}`);
        expect(idx).toBeGreaterThan(cursor);
        cursor = idx;
      }
      // Bounded offloads (linear in turns, never quadratic thrash) and zero main-thread over-bar fallbacks.
      expect(offloads.length).toBeGreaterThan(0);
      expect(offloads.length).toBeLessThanOrEqual(turns.length * 2 + 2);
      expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);

      // Repeated request produces identical output.
      const second = (await sinceView(makeDeps(store), scope, GM, "world:since", moment)) ?? "";
      expect(second).toBe(first);
    } finally {
      noWorker.close();
      await ts.close();
    }
  });

  test("world:since retries on key drift without mixing pre-write changes and post-write due, and rejects under continuous writes", async () => {
    let onOffload: ((input: OffloadFoldInput) => Promise<void>) | null = null;
    const said: string[] = [];
    const ts = await testStore({
      offloadFold: (async (input) => {
        const done = foldSteps(ts.store.envOf(input.user), input.start, input.steps);
        await onOffload?.(input);
        return { ...done, snapshots: [] };
      }) satisfies OffloadFoldFn,
      workerFoldAt: 2,
      snapshotEvery: 10_000,
      statesPerChat: 2,
      turnStatesKept: 0,
      log: (message) => said.push(message),
    });
    const { store, s, world, revision } = ts;
    const noWorker = openStore({
      db: ts.pg!.db,
      registry: registry(),
      worlds: (rev) => ts.worlds.get(rev),
      areas: [STORY_STORE_AREA],
      workerFoldAt: 2,
      snapshotEvery: 10_000,
      statesPerChat: 2,
      turnStatesKept: 0,
    });
    try {
      await s.putWorld(revision, world);
      await s.createChat({ id: CHAT, revision });
      const turns: TurnRow[] = [];
      for (let i = 1; i <= 4; i++) {
        turns.push(
          await play(
            s,
            CHAT,
            `md-${i}`,
            `Drift turn ${i}.`,
            i,
            engine(tick(30), tick(30), goTo("bram", i % 2 === 0 ? "cellar" : "market_square")),
          ),
        );
      }
      const makeDeps = (st: typeof store): SinceDeps => ({
        store: st,
        parts,
        sizes: async () => ({ tokens: tokensOf, most: null, dueItems: 10 }),
        reply: () => null,
        chat: () => null,
        log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      });
      const scope: Scope = { user: USER, chat: CHAT, session: "s-drift", turn: turns[3]!.id };
      const moment: AttachMoment = { task: "Check drift.", stretch: { key: "gm", first: false, since: turns[0]!.id, sinceAt: 0 } };

      // 1. Single concurrent write mid-loop: after scopeRead folds turns[3] (job 1), `turnDue` folds turns[1] (job 2) -> mutate turns[3]
      // by taking back one clock tick & Bram's move, so pre-write changes must be discarded and retried cleanly to match post-write output.
      store.dropCaches();
      said.length = 0;
      let jobN = 0;
      let mutated = false;
      onOffload = async () => {
        jobN++;
        if (!mutated && jobN === 2) {
          mutated = true;
          await s.takeBack(turns[3]!.id, 0);
        }
      };
      const retried = (await sinceView(makeDeps(store), scope, GM, "world:since", moment)) ?? "";
      onOffload = null;
      expect(mutated).toBe(true);
      const cleanPostWrite = (await sinceView(makeDeps(noWorker), scope, GM, "world:since", moment)) ?? "";
      expect(retried).toBe(cleanPostWrite);
      expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);

      // 2. Continuous writes on every `turnDue` fold cause `world:since` to reject after bounded retries instead of looping or returning mixed output.
      const turn1Node = (await s.path(CHAT))[1]!.node;
      store.dropCaches();
      let continuousWrites = 0;
      onOffload = async (input) => {
        if (input.node === turn1Node) {
          continuousWrites++;
          await s.addOwnerChanges(CHAT, engine(goTo("odile", continuousWrites % 2 === 0 ? "common_room" : "cellar")));
        }
      };
      await expect(sinceView(makeDeps(store), scope, GM, "world:since", moment)).rejects.toThrow("world:since");
      onOffload = null;
      expect(continuousWrites).toBe(4);
    } finally {
      noWorker.close();
      await ts.close();
    }
  });
});

describe("story:since and turn:since", () => {
  test("the story record's writes since, and each turn's reply as saved, the stretch's own reply among them, as it went out after", async () => {
    const p = await played();
    const now = scopeAt(p.turns[4] as TurnRow);
    const story = (await sinceView(deps(p), now, DIRECTOR, "story:since", stretchFrom(p))) ?? "";
    expect(story).toContain("BEAT-FOUR");
    expect(story).toContain("opened");
    // The scene was written on the first turn, before the stretch.
    expect(story).not.toContain("Night at the inn");
    const turns = (await sinceView(deps(p), now, GM, "turn:since", stretchFrom(p))) ?? "";
    for (const reply of ["REPLY-TWO", "REPLY-THREE", "REPLY-FOUR"]) expect(turns).toContain(reply);
    expect(turns).not.toContain("REPLY-ONE");
    expect(turns).toContain("Beat opened: BEAT-FOUR");
  });
});

describe("chat:since", () => {
  test("the messages since: the stretch's own turn's reply, then each later turn's, the open turn's player message among them", async () => {
    const p = await played();
    const asked: HistoryRange[] = [];
    const read = (range: HistoryRange): ChatMessage[] => {
      asked.push(range);
      return Array.from({ length: range.to - range.from }, (_, i) => ({ id: `m${range.from + i}`, index: range.from + i, role: (range.from + i) % 2 === 0 ? "user" : "assistant", name: (range.from + i) % 2 === 0 ? "Player" : "Narrator", text: `TEXT-${range.from + i}` }));
    };
    const text = (await sinceView(deps(p, null, read), scopeAt(p.turns[4] as TurnRow), DIRECTOR, "chat:since", stretchFrom(p))) ?? "";
    // Messages 0 and 1 are the first turn's, 2 the second's player message, which the stretch had before it; 3 its reply, then 4 to 8.
    expect(asked).toEqual([{ from: 3, to: 9 }]);
    for (const n of [3, 4, 5, 6, 7, 8]) expect(text).toContain(`TEXT-${n}`);
    expect(text).not.toContain("TEXT-2");
  });
});
