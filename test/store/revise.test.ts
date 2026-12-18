// A revision's attempt in the store (plan §7.8): a new turn of kind `revise` begun beside a played turn as a swipe of its reply,
// holding a copy of every change of that turn, its own and its ended jobs', each as it was recorded and checked where it lands; a
// copied opening of a reality from another takes the reality kept for it under the copy's id. The revised turn stays as it was. The
// reviser takes out what no longer happened (`dropCopied`). Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { isRecord } from "../../src/shared/json";
import { inReality } from "../../src/store/realities";
import { openStore } from "../../src/store/store";
import { FIRST_REALITY, JoinedTurnError, REVISE_TURN, STORE_OPS, StoreInputError, type ChangeInput, type StoreState } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { carried, engine, goTo, hashOf, make, play, POV, registry, testStore, tick, USER, type TestStore } from "./fixtures";

async function chat(): Promise<TestStore> {
  // Move the clock on each read so a turn begun after a job ends has created > ended (§10.9).
  let at = 0;
  const ts = await testStore({ now: () => ++at });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  return ts;
}

/** A turn's rows as the database keeps them, but for what a copy is given anew: its id, its turn and when it was made. */
async function kept(ts: TestStore, turn: string): Promise<Record<string, unknown>[]> {
  return await ts.store.db.all<Record<string, unknown>>(
    'SELECT ord, chat, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, placed, moment, reality FROM change WHERE "user" = ? AND turn = ? ORDER BY ord',
    [USER, turn],
  );
}

/** The realities kept for changes that opened one from another, by the change each is named by, with the state each holds. */
async function keptRealities(ts: TestStore): Promise<Map<string, string>> {
  const rows = await ts.store.db.all<{ node: string; state: string }>(
    'SELECT node, state FROM snapshot WHERE "user" = ? AND kind = \'reality\' ORDER BY node',
    [USER],
  );
  return new Map(rows.map((r) => [r.node, r.state]));
}

const gm = (op: string, value: ChangeInput["value"], reality?: string): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm", ...(reality === undefined ? {} : { reality }) });
const slice = (state: StoreState, id: string) => inReality(state, id) as StoreState;

describe("a revision's attempt", () => {
  test("copies every change of the turn in order, its own and its ended job's, each as recorded, beside it as a swipe, and leaves the turn as it was", async () => {
    const ts = await chat();
    const { s } = ts;
    const t1 = await play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const t2 = await s.beginTurn({ chat: "c", kind: "new" });
    await s.addChanges(t2.id, engine(goTo(POV, "cellar")).map((c) => ({ ...c, handle: "keeper-1", cite: { line: 3 }, precision: "exact" as const, standing: "established" as const, reports: [{ code: "tool_noted" }] })));
    await s.addChanges(t2.id, engine(make("note", "Folded note", POV)).map((c) => ({ ...c, job: "j-note" })));
    await s.addChanges(t2.id, engine(tick(30)));
    await s.tieTurn(t2.id, { message: "m2", hash: hashOf("Down to the cellar."), date: 2 });
    const t3 = await play(s, "c", "m3", "The rain stops.", 3, engine(tick(1)));
    await s.endJob("j-note");
    const before = await s.changes(t2.id);
    const path = await s.path("c");

    const rev = await s.reviseTurn(t2.id);
    // Open, of its own kind, standing where t2 stands: after t1, as a swipe of m2 would.
    expect(rev).toMatchObject({ kind: REVISE_TURN, status: "open", message: null, parent: t1.id, depth: t2.depth });
    expect(rev.node).not.toBe(t2.node);
    // Every row as it was recorded, in order, the job's with its job; its place, its outcome where it lands and its reports the same here.
    expect(await kept(ts, rev.id)).toEqual(await kept(ts, t2.id));
    expect((await s.changes(rev.id)).map((c) => [c.op, c.job, c.applied])).toEqual([
      ["set", null, true],
      ["spawn", "j-note", true],
      ["clock", null, true],
    ]);
    // The revised turn, its rows and the chat's path stand as they were; the later turn too.
    expect(await s.changes(t2.id)).toEqual(before);
    expect(await s.turn(t2.id)).toMatchObject({ status: "done", message: "m2" });
    expect(await s.path("c")).toEqual(path);
    expect((await s.turn(t3.id))?.parent).toBe(t2.id);
    // Inside the attempt, the world is where t2 left it.
    const inside = (await s.stateAt(rev.id)).state.world;
    expect(inside.entities[POV]?.fields.place).toBe("cellar");
    expect(inside.clock).toBe((await s.stateAt(t2.id)).state.world.clock);
  });

  test("tied as the newest reply's swipe, it stands in the turn's place, a job's copy taking effect as the job's change did", async () => {
    const ts = await chat();
    const { s } = ts;
    await play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const t2 = await s.beginTurn({ chat: "c", kind: "new" });
    await s.addChanges(t2.id, engine(goTo(POV, "cellar")));
    await s.addChanges(t2.id, engine(make("note", "Folded note", POV)).map((c) => ({ ...c, job: "j-note" })));
    await s.tieTurn(t2.id, { message: "m2", hash: hashOf("Down to the cellar."), date: 2 });
    await s.endJob("j-note");
    const rev = await s.reviseTurn(t2.id);
    await s.tieTurn(rev.id, { message: "m2", hash: hashOf("Down to the cellar, slowly."), date: 3 });
    expect((await s.path("c")).at(-1)).toMatchObject({ message: "m2", turn: rev.id });
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("cellar");
    // The job's change takes effect before the next turn to begin, as the job's own did on t2's line.
    const next = await s.beginTurn({ chat: "c", kind: "new" });
    expect(carried((await s.stateAt(next.id)).state.world, POV)).toContain("note");
    expect((await s.swipes("c", "m2")).map((t) => t.id)).toEqual([t2.id, rev.id]);
  });

  test("a turn that opened a reality from another: the copy keeps the reality's id and takes the reality kept for it under its own id", async () => {
    const ts = await chat();
    const { s } = ts;
    const t1 = await play(s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
    await play(s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
    const t3 = await s.beginTurn({ chat: "c", kind: "new" });
    await s.addChanges(t3.id, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    const opened = (await s.changes(t3.id))[0];
    const id = isRecord(opened?.value) ? String(opened.value.id) : "";
    await s.addChanges(t3.id, [{ ...engine(goTo(POV, "common_room"))[0]!, reality: id }]);
    await s.tieTurn(t3.id, { message: "m3", hash: hashOf("A memory."), date: 3 });
    const original = await keptRealities(ts);
    expect([...original.keys()]).toEqual([`change:${opened?.id}`]);

    const rev = await s.reviseTurn(t3.id);
    const copies = await s.changes(rev.id);
    expect(copies.map((c) => [c.op, c.reality, c.applied])).toEqual([
      [STORE_OPS.realityOpen, FIRST_REALITY, true],
      ["set", id, true],
    ]);
    expect(copies[0]?.value).toEqual(opened?.value);
    // The reality kept for t3's change stays; a copy of it is kept for the attempt's, named by the copy.
    const now = await keptRealities(ts);
    expect(now.get(`change:${opened?.id}`)).toBe(original.get(`change:${opened?.id}`) as string);
    expect(now.get(`change:${copies[0]?.id}`)).toBe(original.get(`change:${opened?.id}`) as string);
    expect(now.size).toBe(2);
    // Inside the attempt, the reality is open as t3 opened it, opened by the attempt.
    const inside = (await s.stateAt(rev.id)).state;
    expect(slice(inside, id).world.entities[POV]?.fields.place).toBe("common_room");
    expect(inside.others?.[id]?.reality).toMatchObject({ name: "As it was", opened: { turn: rev.id, from: { reality: FIRST_REALITY, turn: t1.id } } });
    expect(inside.world.entities[POV]?.fields.place).toBe("cellar");

    // Tied in t3's place, it is read so from the store alone, by the reality kept under the copy's id.
    await s.tieTurn(rev.id, { message: "m3", hash: hashOf("A memory, clearer."), date: 4 });
    const cold = (await openStore({ db: ts.store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], fingerprint: "another-build" }).user(USER).headState("c")).state;
    expect(slice(cold, id).world.entities[POV]?.fields.place).toBe("common_room");
    expect(slice(cold, id).world.clock).toBe((await s.stateAt(t1.id)).state.world.clock);
  });

  test("is refused for a turn open, dropped, joined or with a job that has not ended", async () => {
    const ts = await chat();
    const { s } = ts;
    const t1 = await play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const open = await s.beginTurn({ chat: "c", kind: "new" });
    await expect((async () => await s.reviseTurn(open.id))()).rejects.toThrow(StoreInputError);
    await expect((async () => await s.reviseTurn((await s.dropTurn(open.id)).id))()).rejects.toThrow(/dropped/);
    const held = await s.beginTurn({ chat: "c", kind: "continue", on: t1.node });
    await s.joinTurn(held.id, t1.id);
    await expect((async () => await s.reviseTurn(held.id))()).rejects.toThrow(JoinedTurnError);
    // A job of the turn still running, whether or not it wrote yet: it is revised once the job ends.
    await ts.store.db.run('INSERT INTO job ("user", id, started, chat, turn, state) VALUES (?, \'j-watch\', 1, \'c\', ?, \'running\')', [USER, t1.id]);
    const turns = (await ts.store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM turn"))?.n;
    await expect((async () => await s.reviseTurn(t1.id))()).rejects.toThrow(/j-watch/);
    expect((await ts.store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM turn"))?.n).toBe(turns);
    await s.endJob("j-watch");
    expect((await s.reviseTurn(t1.id)).kind).toBe(REVISE_TURN);
  });
});

describe("taking copied changes out", () => {
  test("takes out what no longer happened and the reality kept for it, from an open attempt only and only its own rows", async () => {
    const ts = await chat();
    const { s } = ts;
    const t1 = await play(s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
    const t2 = await play(s, "c", "m2", "A memory.", 2, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } }), ...engine(tick(10))]);
    const rev = await s.reviseTurn(t2.id);
    const [open, clock] = await s.changes(rev.id);
    // Not an attempt, or not one of its rows: refused, and nothing goes.
    await expect((async () => await s.dropCopied(t2.id, [(await s.changes(t2.id))[0]!.id]))()).rejects.toThrow(/not an open revision's attempt/);
    await expect((async () => await s.dropCopied(rev.id, [clock!.id, (await s.changes(t2.id))[1]!.id]))()).rejects.toThrow(/is not one of/);
    expect(await s.changes(rev.id)).toHaveLength(2);
    const ticked = (await s.stateAt(rev.id)).state.world.clock;

    expect(await s.dropCopied(rev.id, [open!.id, clock!.id, clock!.id])).toBe(2);
    expect(await s.changes(rev.id)).toEqual([]);
    expect(await s.changes(t2.id)).toHaveLength(2);
    expect([...(await keptRealities(ts)).keys()]).toEqual([`change:${(await s.changes(t2.id))[0]?.id}`]);
    // Its folds are renewed: inside the attempt, nothing of t2 happened.
    const inside = (await s.stateAt(rev.id)).state;
    expect(inside.world.clock).toBe(ticked - 10);
    expect(inside.others).toBeUndefined();
    // Tied, it is no longer open, and takes nothing out.
    await s.tieTurn(rev.id, { message: "m2", hash: hashOf("Nothing remembered."), date: 3 });
    await expect((async () => await s.dropCopied(rev.id, []))()).rejects.toThrow(StoreInputError);
  });

  test("checks what is left again: a copy that stood on one taken out falls with its reason, and one that fell because of it now applies", async () => {
    const ts = await chat();
    const { s } = ts;
    await play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const unlink = { type: "unlink", rel: "in", from: "knife", to: "satchel" } as never;
    // A lamp she lights, and the knife taken out of the satchel twice: the second time there is nothing to take out.
    const t2 = await play(s, "c", "m2", "She lights a lamp and takes out the knife.", 2, engine(make("lamp", "Brass lamp", POV), { type: "set", entity: "lamp", field: "lit", value: true } as never, unlink, unlink));
    expect((await s.changes(t2.id)).map((c) => [c.op, c.applied])).toEqual([
      ["spawn", true],
      ["set", true],
      ["unlink", true],
      ["unlink", false],
    ]);
    const rev = await s.reviseTurn(t2.id);
    const [spawn, lit, first, second] = await s.changes(rev.id);

    // There was no lamp: lighting it no longer applies, with the reason the store gives, and the attempt's world has no lamp.
    await s.dropCopied(rev.id, [spawn!.id]);
    expect((await s.changes(rev.id)).find((c) => c.id === lit!.id)).toMatchObject({ applied: false, reports: [{ code: "missing_entity" }] });
    expect((await s.stateAt(rev.id)).state.world.entities.lamp).toBeUndefined();
    // She took the knife out once: the copy that fell because the first stood in its place now applies, and the knife is out.
    await s.dropCopied(rev.id, [first!.id]);
    expect((await s.changes(rev.id)).map((c) => [c.id, c.applied, c.reports])).toEqual([
      [lit!.id, false, [{ code: "missing_entity" }]],
      [second!.id, true, []],
    ]);
    expect(carried((await s.stateAt(rev.id)).state.world, "satchel")).not.toContain("knife");
    // The revised turn's own rows stand as they were.
    expect((await s.changes(t2.id)).map((c) => c.applied)).toEqual([true, true, true, false]);
  });
});
