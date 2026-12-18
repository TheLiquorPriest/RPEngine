// The new fold (plan §6.3): state is the changes along a path, applied by the packs' own handlers.
// Each change carries its lane; a change that does not apply is recorded with its report, and
// nothing a change says makes the store throw or refuse.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import type { LedgerEvent, PackEvent } from "../../src/shared/ledger";
import { applyEvent } from "../../src/engine/events";
import type { PackDef } from "../../src/engine/registry";
import { createRegistry } from "../../src/engine/registry-impl";
import { initialState } from "../../src/engine/world-state";
import { ALL_PACKS } from "../../src/packs/index";
import { StoreInputError, type ChangeInput } from "../../src/store/types";
import { carried, engine, goTo, hand, hashOf, make, pay, play, POV, registry, testStore, tick } from "./fixtures";

describe("the new fold", () => {
  test("changes fold through the packs' own handlers to the state today's handlers give, each marked with its lane", async () => {
    const { s, world, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    const events: LedgerEvent[] = [
      tick(45),
      goTo(POV, "cellar"),
      pay("acct_wren", 350, "A round for the cellar"),
      make("lamp", "Lamp", POV),
      ...hand("knife", "satchel", "bram"),
      { type: "relationships.regard", data: { from: "bram", to: POV, deltas: { trust: 4 }, why: "she paid" } },
      { type: "castlife.need", data: { entity: POV, need: "hunger", delta: -30, at: 0, from: 60 } },
    ];
    const t = await play(s, "c", "m1", "A round, and a lamp.", 1, [...engine(...events), { lane: "story", op: "store.note", value: { at: "cellar", text: "warmer than it looks" }, by: "author", source: "author" }]);
    // The same events through today's reducers, one after another, from the world's own start.
    const reg = registry();
    const direct = initialState(world, revision, reg);
    for (const e of events) applyEvent(reg, e, direct, reg.context(world, direct));
    const head = (await s.headState("c")).state;
    expect(hashJson(head.world)).toBe(hashJson(direct));
    expect(carried(head.world, "bram")).toEqual(["knife"]);
    expect(head.notes.cellar?.text).toBe("warmer than it looks");
    expect((await s.changes(t.id)).map((c) => [c.lane, c.op, c.applied])).toEqual([
      ...events.map((e) => ["engine", e.type, true]),
      ["story", "store.note", true],
    ]);
  });

  test("a change that does not apply is recorded with its report and left unapplied; nothing is refused and nothing throws", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    const t = await s.beginTurn({ chat: "c", kind: "normal" });
    const { changes, state } = await s.addChanges(t.id, [
      ...engine({ type: "set", entity: "nobody", field: "place", value: "cellar" }, { type: "post", lines: [{ account: "acct_wren", amount: -100 }, { account: "economy.external:market", amount: 90 }], memo: "Short" }, { type: "nopack.thing", data: {} }),
      { lane: "engine", op: "store.marker", value: { kind: "migrate", to: "rev_nowhere" }, by: "gm" },
      ...engine(tick(20)),
    ]);
    expect(changes.map((c) => c.applied)).toEqual([false, false, false, false, true]);
    expect(changes.map((c) => c.reports.map((r) => r.code))).toEqual([["missing_entity"], ["unbalanced"], ["unknown_event"], ["unknown_revision"], []]);
    // A report is a code and its values: no sentence of the store's or of a handler's goes with it.
    expect(changes[1]?.reports[0]).toEqual({ code: "unbalanced" });
    expect(state.world.clock - (await s.headState("c")).state.world.clock).toBe(20);
    expect(state.world.accounts).toEqual({});
  });

  test("a change keeps what its source cites, as its writer gave it, and none when it gives none", async () => {
    const { s, store, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    const t = await s.beginTurn({ chat: "c", kind: "normal" });
    const improvised = { searched: ["lamp", "lantern"] };
    const { changes } = await s.addChanges(t.id, [
      { ...(engine(make("lamp", "Lamp", POV))[0] as ChangeInput), source: "improvised", cite: improvised },
      { ...(engine(goTo(POV, "cellar"))[0] as ChangeInput), source: "player", cite: "msg-3" },
      ...engine(tick(5)),
    ]);
    expect(changes.map((c) => c.cite)).toEqual([improvised, "msg-3", null]);
    expect((await s.changes(t.id)).map((c) => c.cite)).toEqual([improvised, "msg-3", null]);
    expect((await s.changes(t.id)).map((c) => c.source)).toEqual(["improvised", "player", "gm"]);
    // What it cites is kept beside the change and never folded: the state is the same without it.
    const plain = await testStore();
    await plain.s.createChat({ id: "c", revision: plain.revision });
    const p = await plain.s.beginTurn({ chat: "c", kind: "normal" });
    await plain.s.addChanges(p.id, engine(make("lamp", "Lamp", POV), goTo(POV, "cellar"), tick(5)));
    expect(hashJson((await s.stateAt(t.id)).state.world)).toBe(hashJson((await plain.s.stateAt(p.id)).state.world));
    // A cite that is not JSON is the one thing refused, and nothing is recorded.
    await expect((async () => await s.addChanges(t.id, [{ ...(engine(tick(1))[0] as ChangeInput), cite: (() => "a function") as unknown as ChangeInput["cite"] }]))()).rejects.toThrow(StoreInputError);
    expect((await store.db.get<{ n: number }>("SELECT count(*) AS n FROM change WHERE turn = ?", [t.id]))?.n).toBe(3);
  });

  test("a unit of grouped events lands whole or not at all", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    const t = await s.beginTurn({ chat: "c", kind: "normal" });
    const unit: LedgerEvent[] = [
      { ...make("token", "Brass token", POV), group: "g1" },
      { type: "set", entity: "nobody", field: "mood", value: "glad", group: "g1" },
    ];
    const { changes, state } = await s.addChanges(t.id, [...engine(...unit), ...engine({ type: "link", rel: "in", from: "cask", to: POV, tiedTo: ["g1"] })]);
    expect(changes.map((c) => c.applied)).toEqual([false, false, false]);
    expect(changes[0]?.reports[0]).toEqual({ code: "missing_entity" });
    expect(changes[2]?.reports[0]?.code).toBe("tied");
    expect(state.world.entities.token).toBeUndefined();
    expect(carried(state.world, POV)).not.toContain("cask");
  });

  test("staged changes show inside their turn and not outside it; a dropped turn never joins the path", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    await play(s, "c", "m1", "Morning.", 1, engine(tick(10)));
    const open = await s.beginTurn({ chat: "c", kind: "normal" });
    await s.addChanges(open.id, engine(goTo(POV, "cellar")));
    await s.addChanges(open.id, engine(make("map", "Folded map", POV)).map((c) => ({ ...c, by: "helper-definition", handle: "helper" })));
    expect((await s.stateAt(open.id)).state.world.entities[POV]?.fields.place).toBe("cellar");
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("common_room");
    // The lead takes back one helper's writes; the rest stay staged.
    expect(await s.dropStaged(open.id, "helper")).toBe(1);
    expect((await s.stateAt(open.id)).state.world.entities.map).toBeUndefined();
    await s.dropTurn(open.id);
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("common_room");
    await expect((async () => await s.addChanges(open.id, engine(tick(1))))()).rejects.toThrow(StoreInputError);
  });

  test("what is left of a turn after one run's writes are taken back is checked again: a change that stood on them falls with its reason", async () => {
    const { s, revision } = await testStore();
    await s.createChat({ id: "c", revision });
    await play(s, "c", "m1", "Morning.", 1, engine(tick(10)));
    const open = await s.beginTurn({ chat: "c", kind: "normal" });
    await s.addChanges(open.id, engine(make("lamp", "Brass lamp", POV)).map((c) => ({ ...c, handle: "helper" })));
    await s.addChanges(open.id, engine({ type: "set", entity: "lamp", field: "lit", value: true } as never));
    expect((await s.changes(open.id)).map((c) => c.applied)).toEqual([true, true]);
    expect(await s.dropStaged(open.id, "helper")).toBe(1);
    expect((await s.changes(open.id)).map((c) => [c.op, c.applied, c.reports])).toEqual([["set", false, [{ code: "missing_entity" }]]]);
    expect((await s.stateAt(open.id)).state.world.entities.lamp).toBeUndefined();
  });

  test("what a tied turn recorded after a mark is taken back, and the head state with it; what came before and a job's changes stay; a dropped turn is refused", async () => {
    let at = 0;
    const { s, revision } = await testStore({ now: () => ++at });
    await s.createChat({ id: "c", revision });
    const t = await play(s, "c", "m1", "Morning.", 1, engine(goTo(POV, "cellar")));
    const mark = (await s.changes(t.id)).at(-1)!.ord;
    // What a continue of the turn records joins the path at once: the turn is tied. What a job of the turn records waits for the job to end.
    await s.addChanges(t.id, engine(make("map", "Folded map", POV)));
    await s.addChanges(t.id, engine(make("lamp", "Lamp", POV)).map((c) => ({ ...c, job: "job-1" })));
    expect((await s.headState("c")).state.world.entities.map).toBeDefined();
    expect(await s.takeBack(t.id, mark)).toBe(1);
    const head = (await s.headState("c")).state.world;
    expect(head.entities.map).toBeUndefined();
    expect(head.entities.lamp).toBeUndefined();
    expect(head.entities[POV]?.fields.place).toBe("cellar");
    expect((await s.changes(t.id)).map((c) => [c.ord, c.job])).toEqual([
      [mark, null],
      [mark + 2, "job-1"],
    ]);
    // Once the job has ended, its change is there from the start of the next turn to begin, even one dropped later.
    await s.endJob("job-1");
    const gone = await s.beginTurn({ chat: "c", kind: "normal" });
    expect((await s.stateAt(gone.id)).state.world.entities.lamp).toBeDefined();
    await s.dropTurn(gone.id);
    await expect((async () => await s.takeBack(gone.id, -1))()).rejects.toThrow(StoreInputError);
    await expect((async () => await s.addChanges(t.id, engine(tick(1)).map((c) => ({ ...c, job: "job-1" }))))()).rejects.toThrow("job job-1 has ended");
  });

  test("a handler that throws is reported on its change by a code alone, its error goes to the log, and the fold goes on", async () => {
    const fragile: PackDef = {
      id: "fragile",
      label: "A pack whose reducer fails",
      version: 1,
      domain: null,
      requires: [],
      register(r) {
        r.event<PackEvent>({
          type: "fragile.break",
          validate: () => null,
          apply: () => {
            throw new Error("the reducer broke");
          },
          describe: () => "breaks",
        });
      },
    };
    const failures: { op: string; error: unknown }[] = [];
    const { s, revision } = await testStore({ registry: createRegistry([...ALL_PACKS, fragile]), handlerFailed: (f) => failures.push(f) });
    await s.createChat({ id: "c", revision });
    const t = await s.beginTurn({ chat: "c", kind: "normal" });
    const { changes, state } = await s.addChanges(t.id, engine({ type: "fragile.break", data: {} }, tick(3)));
    expect(changes.map((c) => [c.applied, c.reports])).toEqual([
      [false, [{ code: "failed", values: { fault: true } }]],
      [true, []],
    ]);
    expect(failures.map((f) => [f.op, f.error instanceof Error ? f.error.message : String(f.error)])).toEqual([["fragile.break", "the reducer broke"]]);
    expect(state.world.clock - (await s.headState("c")).state.world.clock).toBe(3);
  });

  test("a job's change takes effect just before the first turn to begin after the job ended; where a later turn wrote the same part, its value stands and a report says so", async () => {
    let at = 0;
    const { s, revision } = await testStore({ now: () => ++at });
    await s.createChat({ id: "c", revision });
    const t1 = await play(s, "c", "m1", "She checks her satchel.", 1, engine(tick(5)));
    const t2 = await play(s, "c", "m2", "She lends Bram her knife.", 2, engine(...hand("knife", "satchel", "bram")));
    // A job of the first turn records, late, that Odile had taken the knife, and that she had lit a lamp.
    await s.addChanges(t1.id, engine(...hand("knife", "satchel", "odile"), make("lamp", "Lamp", "odile")).map((c) => ({ ...c, job: "job-7" })));
    // No turn begun before the job ended has its state changed, nor does the head.
    const second = hashJson((await s.stateAt(t2.id)).state);
    await s.endJob("job-7");
    expect(hashJson((await s.stateAt(t2.id)).state)).toBe(second);
    expect((await s.headState("c")).state.world.entities.lamp).toBeUndefined();
    // From the next turn's start: the lamp; the knife stays with Bram, whose turn wrote it after the job's own, and the report says which.
    const t3 = await s.beginTurn({ chat: "c", kind: "normal" });
    const start = await s.stateAt(t3.id);
    expect(start.state.world.entities.lamp).toBeDefined();
    expect(carried(start.state.world, "bram")).toEqual(["knife"]);
    const later = [{ code: "later_value", values: { turn: 2 } }];
    expect(start.notApplied.map((n) => [n.turn, n.op, n.reports])).toEqual([
      [t1.id, "unlink", later],
      [t1.id, "link", later],
    ]);
    expect((await s.jobsBefore(t3.id)).map((j) => [j.change.op, j.change.job, j.applied])).toEqual([
      ["unlink", "job-7", false],
      ["link", "job-7", false],
      ["spawn", "job-7", true],
    ]);
    // It keeps its place: another swipe of the third reply starts from the same state.
    await s.tieTurn(t3.id, { message: "m3", hash: hashOf("She waits."), date: 3 });
    const swipe = await s.beginTurn({ chat: "c", kind: "swipe", target: "m3" });
    expect(hashJson((await s.stateAt(swipe.id)).state.world)).toBe(hashJson(start.state.world));
    expect((await s.changes(t1.id)).at(-1)?.job).toBe("job-7");
  });
});
