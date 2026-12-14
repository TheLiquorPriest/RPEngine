// A revision's attempt in the store (plan §7.8): a new turn of kind `revise` begun beside a played turn as a swipe of its reply,
// holding a copy of every change of that turn, its own and its ended jobs', each as it was recorded and checked where it lands; a
// copied opening of a reality from another takes the reality kept for it under the copy's id. The revised turn stays as it was. The
// reviser takes out what no longer happened (`dropCopied`). Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { isRecord } from "../../src/shared/json";
import { inReality } from "../../src/store/realities";
import { openStore } from "../../src/store/store";
import { FIRST_REALITY, JoinedTurnError, REVISE_TURN, STORE_OPS, StoreInputError, type ChangeInput, type StoreState } from "../../src/store/types";
import { STORY_STORE_AREA } from "../../src/story";
import { carried, engine, goTo, hashOf, make, play, POV, registry, testStore, tick, USER, type TestStore } from "./fixtures";

function chat(): TestStore {
  // Move the clock on each read so a turn begun after a job ends has created > ended (§10.9).
  let at = 0;
  const ts = testStore({ now: () => ++at });
  ts.s.createChat({ id: "c", revision: ts.revision });
  return ts;
}

/** A turn's rows as the database keeps them, but for what a copy is given anew: its id, its turn and when it was made. */
function kept(ts: TestStore, turn: string): Record<string, unknown>[] {
  return ts.store.db
    .query<Record<string, unknown>, [string, string]>("SELECT ord, chat, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, placed, moment, reality FROM change WHERE user = ? AND turn = ? ORDER BY ord")
    .all(USER, turn);
}

/** The realities kept for changes that opened one from another, by the change each is named by, with the state each holds. */
function keptRealities(ts: TestStore): Map<string, string> {
  return new Map(ts.store.db.query<{ node: string; state: string }, [string]>("SELECT node, state FROM snapshot WHERE user = ? AND kind = 'reality' ORDER BY node").all(USER).map((r) => [r.node, r.state]));
}

const gm = (op: string, value: ChangeInput["value"], reality?: string): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm", ...(reality === undefined ? {} : { reality }) });
const slice = (state: StoreState, id: string) => inReality(state, id) as StoreState;

describe("a revision's attempt", () => {
  test("copies every change of the turn in order, its own and its ended job's, each as recorded, beside it as a swipe, and leaves the turn as it was", () => {
    const ts = chat();
    const { s } = ts;
    const t1 = play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const t2 = s.beginTurn({ chat: "c", kind: "new" });
    s.addChanges(t2.id, engine(goTo(POV, "cellar")).map((c) => ({ ...c, handle: "keeper-1", cite: { line: 3 }, precision: "exact" as const, standing: "established" as const, reports: [{ code: "tool_noted" }] })));
    s.addChanges(t2.id, engine(make("note", "Folded note", POV)).map((c) => ({ ...c, job: "j-note" })));
    s.addChanges(t2.id, engine(tick(30)));
    s.tieTurn(t2.id, { message: "m2", hash: hashOf("Down to the cellar."), date: 2 });
    const t3 = play(s, "c", "m3", "The rain stops.", 3, engine(tick(1)));
    s.endJob("j-note");
    const before = s.changes(t2.id);
    const path = s.path("c");

    const rev = s.reviseTurn(t2.id);
    // Open, of its own kind, standing where t2 stands: after t1, as a swipe of m2 would.
    expect(rev).toMatchObject({ kind: REVISE_TURN, status: "open", message: null, parent: t1.id, depth: t2.depth });
    expect(rev.node).not.toBe(t2.node);
    // Every row as it was recorded, in order, the job's with its job; its place, its outcome where it lands and its reports the same here.
    expect(kept(ts, rev.id)).toEqual(kept(ts, t2.id));
    expect(s.changes(rev.id).map((c) => [c.op, c.job, c.applied])).toEqual([
      ["set", null, true],
      ["spawn", "j-note", true],
      ["clock", null, true],
    ]);
    // The revised turn, its rows and the chat's path stand as they were; the later turn too.
    expect(s.changes(t2.id)).toEqual(before);
    expect(s.turn(t2.id)).toMatchObject({ status: "done", message: "m2" });
    expect(s.path("c")).toEqual(path);
    expect(s.turn(t3.id)?.parent).toBe(t2.id);
    // Inside the attempt, the world is where t2 left it.
    const inside = s.stateAt(rev.id).state.world;
    expect(inside.entities[POV]?.fields.place).toBe("cellar");
    expect(inside.clock).toBe(s.stateAt(t2.id).state.world.clock);
  });

  test("tied as the newest reply's swipe, it stands in the turn's place, a job's copy taking effect as the job's change did", () => {
    const ts = chat();
    const { s } = ts;
    play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const t2 = s.beginTurn({ chat: "c", kind: "new" });
    s.addChanges(t2.id, engine(goTo(POV, "cellar")));
    s.addChanges(t2.id, engine(make("note", "Folded note", POV)).map((c) => ({ ...c, job: "j-note" })));
    s.tieTurn(t2.id, { message: "m2", hash: hashOf("Down to the cellar."), date: 2 });
    s.endJob("j-note");
    const rev = s.reviseTurn(t2.id);
    s.tieTurn(rev.id, { message: "m2", hash: hashOf("Down to the cellar, slowly."), date: 3 });
    expect(s.path("c").at(-1)).toMatchObject({ message: "m2", turn: rev.id });
    expect(s.headState("c").state.world.entities[POV]?.fields.place).toBe("cellar");
    // The job's change takes effect before the next turn to begin, as the job's own did on t2's line.
    const next = s.beginTurn({ chat: "c", kind: "new" });
    expect(carried(s.stateAt(next.id).state.world, POV)).toContain("note");
    expect(s.swipes("c", "m2").map((t) => t.id)).toEqual([t2.id, rev.id]);
  });

  test("a turn that opened a reality from another: the copy keeps the reality's id and takes the reality kept for it under its own id", () => {
    const ts = chat();
    const { s } = ts;
    const t1 = play(s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
    play(s, "c", "m2", "Down to the cellar.", 2, engine(goTo(POV, "cellar"), tick(30)));
    const t3 = s.beginTurn({ chat: "c", kind: "new" });
    s.addChanges(t3.id, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
    const opened = s.changes(t3.id)[0];
    const id = isRecord(opened?.value) ? String(opened.value.id) : "";
    s.addChanges(t3.id, [{ ...engine(goTo(POV, "common_room"))[0]!, reality: id }]);
    s.tieTurn(t3.id, { message: "m3", hash: hashOf("A memory."), date: 3 });
    const original = keptRealities(ts);
    expect([...original.keys()]).toEqual([`change:${opened?.id}`]);

    const rev = s.reviseTurn(t3.id);
    const copies = s.changes(rev.id);
    expect(copies.map((c) => [c.op, c.reality, c.applied])).toEqual([
      [STORE_OPS.realityOpen, FIRST_REALITY, true],
      ["set", id, true],
    ]);
    expect(copies[0]?.value).toEqual(opened?.value);
    // The reality kept for t3's change stays; a copy of it is kept for the attempt's, named by the copy.
    const now = keptRealities(ts);
    expect(now.get(`change:${opened?.id}`)).toBe(original.get(`change:${opened?.id}`) as string);
    expect(now.get(`change:${copies[0]?.id}`)).toBe(original.get(`change:${opened?.id}`) as string);
    expect(now.size).toBe(2);
    // Inside the attempt, the reality is open as t3 opened it, opened by the attempt.
    const inside = s.stateAt(rev.id).state;
    expect(slice(inside, id).world.entities[POV]?.fields.place).toBe("common_room");
    expect(inside.others?.[id]?.reality).toMatchObject({ name: "As it was", opened: { turn: rev.id, from: { reality: FIRST_REALITY, turn: t1.id } } });
    expect(inside.world.entities[POV]?.fields.place).toBe("cellar");

    // Tied in t3's place, it is read so from the store alone, by the reality kept under the copy's id.
    s.tieTurn(rev.id, { message: "m3", hash: hashOf("A memory, clearer."), date: 4 });
    const cold = openStore({ db: ts.store.db, registry: registry(), worlds: (r) => ts.worlds.get(r), areas: [STORY_STORE_AREA], fingerprint: "another-build" }).user(USER).headState("c").state;
    expect(slice(cold, id).world.entities[POV]?.fields.place).toBe("common_room");
    expect(slice(cold, id).world.clock).toBe(s.stateAt(t1.id).state.world.clock);
  });

  test("is refused for a turn open, dropped, joined or with a job that has not ended", () => {
    const ts = chat();
    const { s } = ts;
    const t1 = play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const open = s.beginTurn({ chat: "c", kind: "new" });
    expect(() => s.reviseTurn(open.id)).toThrow(StoreInputError);
    expect(() => s.reviseTurn(s.dropTurn(open.id).id)).toThrow(/dropped/);
    const held = s.beginTurn({ chat: "c", kind: "continue", on: t1.node });
    s.joinTurn(held.id, t1.id);
    expect(() => s.reviseTurn(held.id)).toThrow(JoinedTurnError);
    // A job of the turn still running, whether or not it wrote yet: it is revised once the job ends.
    ts.store.db.run("INSERT INTO job (user, id, started, chat, turn, state) VALUES (?, 'j-watch', 1, 'c', ?, 'running')", [USER, t1.id]);
    const turns = ts.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM turn").get()?.n;
    expect(() => s.reviseTurn(t1.id)).toThrow(/j-watch/);
    expect(ts.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM turn").get()?.n).toBe(turns);
    s.endJob("j-watch");
    expect(s.reviseTurn(t1.id).kind).toBe(REVISE_TURN);
  });
});

describe("taking copied changes out", () => {
  test("takes out what no longer happened and the reality kept for it, from an open attempt only and only its own rows", () => {
    const ts = chat();
    const { s } = ts;
    const t1 = play(s, "c", "m1", "To the market.", 1, engine(goTo(POV, "market_square")));
    const t2 = play(s, "c", "m2", "A memory.", 2, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } }), ...engine(tick(10))]);
    const rev = s.reviseTurn(t2.id);
    const [open, clock] = s.changes(rev.id);
    // Not an attempt, or not one of its rows: refused, and nothing goes.
    expect(() => s.dropCopied(t2.id, [s.changes(t2.id)[0]!.id])).toThrow(/not an open revision's attempt/);
    expect(() => s.dropCopied(rev.id, [clock!.id, s.changes(t2.id)[1]!.id])).toThrow(/is not one of/);
    expect(s.changes(rev.id)).toHaveLength(2);
    const ticked = s.stateAt(rev.id).state.world.clock;

    expect(s.dropCopied(rev.id, [open!.id, clock!.id, clock!.id])).toBe(2);
    expect(s.changes(rev.id)).toEqual([]);
    expect(s.changes(t2.id)).toHaveLength(2);
    expect([...keptRealities(ts).keys()]).toEqual([`change:${s.changes(t2.id)[0]?.id}`]);
    // Its folds are renewed: inside the attempt, nothing of t2 happened.
    const inside = s.stateAt(rev.id).state;
    expect(inside.world.clock).toBe(ticked - 10);
    expect(inside.others).toBeUndefined();
    // Tied, it is no longer open, and takes nothing out.
    s.tieTurn(rev.id, { message: "m2", hash: hashOf("Nothing remembered."), date: 3 });
    expect(() => s.dropCopied(rev.id, [])).toThrow(StoreInputError);
  });

  test("checks what is left again: a copy that stood on one taken out falls with its reason, and one that fell because of it now applies", () => {
    const ts = chat();
    const { s } = ts;
    play(s, "c", "m1", "Rain on the roof.", 1, engine(tick(5)));
    const unlink = { type: "unlink", rel: "in", from: "knife", to: "satchel" } as never;
    // A lamp she lights, and the knife taken out of the satchel twice: the second time there is nothing to take out.
    const t2 = play(s, "c", "m2", "She lights a lamp and takes out the knife.", 2, engine(make("lamp", "Brass lamp", POV), { type: "set", entity: "lamp", field: "lit", value: true } as never, unlink, unlink));
    expect(s.changes(t2.id).map((c) => [c.op, c.applied])).toEqual([
      ["spawn", true],
      ["set", true],
      ["unlink", true],
      ["unlink", false],
    ]);
    const rev = s.reviseTurn(t2.id);
    const [spawn, lit, first, second] = s.changes(rev.id);

    // There was no lamp: lighting it no longer applies, with the reason the store gives, and the attempt's world has no lamp.
    s.dropCopied(rev.id, [spawn!.id]);
    expect(s.changes(rev.id).find((c) => c.id === lit!.id)).toMatchObject({ applied: false, reports: [{ code: "missing_entity" }] });
    expect(s.stateAt(rev.id).state.world.entities.lamp).toBeUndefined();
    // She took the knife out once: the copy that fell because the first stood in its place now applies, and the knife is out.
    s.dropCopied(rev.id, [first!.id]);
    expect(s.changes(rev.id).map((c) => [c.id, c.applied, c.reports])).toEqual([
      [lit!.id, false, [{ code: "missing_entity" }]],
      [second!.id, true, []],
    ]);
    expect(carried(s.stateAt(rev.id).state.world, "satchel")).not.toContain("knife");
    // The revised turn's own rows stand as they were.
    expect(s.changes(t2.id).map((c) => c.applied)).toEqual([true, true, true, false]);
  });
});
