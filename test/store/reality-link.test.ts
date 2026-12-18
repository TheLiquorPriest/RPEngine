// A reality linked to another world (plan 3.2.2.4 §2.1.9, `store.reality.link`): from the change on its meta names that world and its
// state is read against it; a thing of a kind that world does not define stays as it was and is listed as not applying; a swipe of the
// link's turn takes it back with the reality whole. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { inReality, realitiesOf } from "../../src/store/realities";
import { FIRST_REALITY, STORE_OPS, StoreInputError, type ChangeInput, type StoreState } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { engine, inventedWorld, play, POV, SHIPPED_LAYOUT, shown, testStore, tick } from "./fixtures";

/** The Hollow Vale as it stands later: a Glass Hall built in Thornbury. */
function laterWorld(): WorldDoc {
  const w = inventedWorld();
  return { ...w, places: { ...w.places, glass_hall: { id: "glass_hall", name: "Glass Hall", parent: "thornbury", fields: {} } } };
}

/** The Grey Vale: the same places, and no kind of its own, so no character of the Hollow Vale is of a kind it defines. */
function greyWorld(): WorldDoc {
  return { ...inventedWorld(), id: "world-grey", name: "The Grey Vale", kinds: {} };
}

const gm = (op: string, value: ChangeInput["value"], reality?: string): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm", ...(reality === undefined ? {} : { reality }) });
const slice = (state: StoreState, id: string) => inReality(state, id) as StoreState;

async function linked() {
  const later = laterWorld();
  const grey = greyWorld();
  const ts = await testStore({ more: [later, grey] });
  await ts.s.createChat({ id: "c", revision: ts.revision });
  // The chat's world as it stood at its first turn, opened again as a reality of its own.
  const t1 = await play(ts.s, "c", "m1", "Rain.", 1, engine(tick(5)));
  const t2 = await play(ts.s, "c", "m2", "A memory.", 2, [gm(STORE_OPS.realityOpen, { name: "As it was", from: { reality: FIRST_REALITY, turn: t1.id } })]);
  return { ts, t1, t2, later: { id: later.id, revision: hashJson(later) }, grey: { id: grey.id, revision: hashJson(grey) } };
}

describe("a reality linked to another world", () => {
  test("names that world from the change on, and is read against it, in its own reality alone", async () => {
    const { ts, later, grey } = await linked();
    const t3 = await play(ts.s, "c", "m3", "Years pass there.", 3, [gm(STORE_OPS.realityLink, { id: "r2", world: later })]);
    const link = (await ts.s.changes(t3.id))[0];
    expect(link?.applied).toBe(true);
    expect(link?.reports).toEqual([]);
    let state = (await ts.s.headState("c")).state;
    expect(slice(state, "r2").world.revision).toBe(later.revision);
    expect(realitiesOf(state).map((r) => [r.id, r.world.id, r.revision])).toEqual([
      [FIRST_REALITY, "world-thornbury", ts.revision],
      ["r2", "world-thornbury", later.revision],
    ]);
    expect(state.others?.r2?.reality).toMatchObject({ name: "As it was", world: later });
    // The scene's reality still plays the chat's own revision.
    expect(state.world.revision).toBe(ts.revision);
    // Linked to another world with the scene in it, the world state is of that world.
    await play(ts.s, "c", "m4", "Greyer still.", 4, [gm(STORE_OPS.realityLink, { id: "r2", world: grey }), gm(STORE_OPS.realityScene, { id: "r2" })]);
    state = (await ts.s.headState("c")).state;
    expect(state.reality).toMatchObject({ id: "r2", world: grey });
    expect(state.world.revision).toBe(grey.revision);
    const t5 = await ts.s.beginTurn({ chat: "c", kind: "normal" });
    expect((await worldState(ts.s, { chat: "c", turn: t5.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 })).reality).toEqual({ id: "r2", name: "As it was", world: { id: "world-grey", name: "The Grey Vale", revision: grey.revision } });
  });

  test("a thing of a kind the world does not define is listed as not applying, never dropped, and keeps its place in the fold", async () => {
    const { ts, grey } = await linked();
    const before = slice((await ts.s.headState("c")).state, "r2").world.entities;
    const t3 = await play(ts.s, "c", "m3", "The colour drains.", 3, [{ ...gm(STORE_OPS.realityLink, { id: "r2", world: grey }), by: "player" }]);
    const link = (await ts.s.changes(t3.id))[0];
    expect(link?.applied).toBe(true);
    const people = Object.keys(before)
      .filter((id) => before[id]?.kind === "character")
      .sort();
    expect(people).toContain(POV);
    expect(link?.reports).toEqual([{ code: "kinds_not_defined", values: { reality: "r2", kinds: ["character"], things: people } }]);
    // Every one of them is still there, as it was; the clock there runs on.
    await play(ts.s, "c", "m4", "An hour there.", 4, [gm("clock", tick(60) as unknown as ChangeInput["value"], "r2")]);
    const after = slice((await ts.s.headState("c")).state, "r2").world;
    expect(after.revision).toBe(grey.revision);
    expect(hashJson(after.entities)).toBe(hashJson(before));
    // Listed where he looks: a link someone made is unsettled for its report.
    expect((await ts.s.unsettledOf("c", t3.id)).find((u) => u.change.id === link?.id)?.why).toContain("reported");
  });

  test("a swipe of the link's turn takes it back: the reality is read against its own world again, whole", async () => {
    const { ts, t2, grey } = await linked();
    const before = hashJson((await ts.s.headState("c")).state);
    await play(ts.s, "c", "m3", "The colour drains.", 3, [gm(STORE_OPS.realityLink, { id: "r2", world: grey })]);
    const chat = (third: [string, string, number]) => shown(["u1", "go"], ["m1", "Rain.", 1], ["u2", "remember"], ["m2", "A memory.", 2], ["u3", "drain"], third);
    await ts.s.sync("c", chat(["m3", "The colour drains.", 3]));
    expect(slice((await ts.s.headState("c")).state, "r2").world.revision).toBe(grey.revision);
    const stay = await ts.s.beginTurn({ chat: "c", kind: "swipe", on: t2.node });
    await ts.s.tieTurn(stay.id, { message: "m3", hash: "h-stay", date: 33 });
    await ts.s.sync("c", chat(["m3", "", 33]).map((m) => (m.id === "m3" ? { ...m, hash: "h-stay" } : m)));
    const state = (await ts.s.headState("c")).state;
    expect(hashJson(state)).toBe(before);
    expect(state.others?.r2?.reality.world).toEqual({ id: "world-thornbury", revision: ts.revision });
  });

  test("the chat's first reality is never linked, wherever the scene is; a reality not open, or a revision not stored, does not apply", async () => {
    const { ts, later, grey } = await linked();
    const before = (await ts.s.headState("c")).state;
    const t3 = await play(ts.s, "c", "m3", "Home changes.", 3, [gm(STORE_OPS.realityLink, { id: FIRST_REALITY, world: later }), gm(STORE_OPS.realityLink, { id: "r9", world: later }), gm(STORE_OPS.realityLink, { id: "r2", world: { id: later.id, revision: "no-such-revision" } })]);
    expect((await ts.s.changes(t3.id)).map((c) => [c.applied, c.reports.map((r) => r.code)])).toEqual([
      [false, ["reality_first"]],
      [false, ["unknown_reality"]],
      [false, ["unknown_revision"]],
    ]);
    expect(hashJson((await ts.s.headState("c")).state)).toBe(hashJson(before));
    // With the scene elsewhere, the first reality is still the chat's own.
    const t4 = await play(ts.s, "c", "m4", "Away from home.", 4, [gm(STORE_OPS.realityScene, { id: "r2" }), gm(STORE_OPS.realityLink, { id: FIRST_REALITY, world: grey })]);
    expect((await ts.s.changes(t4.id)).map((c) => c.applied)).toEqual([true, false]);
    const state = (await ts.s.headState("c")).state;
    expect(state.others?.[FIRST_REALITY]?.world.revision).toBe(ts.revision);
    expect(state.others?.[FIRST_REALITY]?.reality.world).toEqual({ id: "world-thornbury", revision: ts.revision });
    await expect((async () => await ts.s.addChanges((await ts.s.beginTurn({ chat: "c", kind: "normal" })).id, [gm(STORE_OPS.realityLink, { id: "r2" })]))()).rejects.toThrow(StoreInputError);
  });
});
