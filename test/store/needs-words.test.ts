// What a turn is told of a person's needs (DESIGN §8): in the words the Needs view shows the player, through the one reading
// (`needsOf`), never the record they are kept in: the world state and world_query's tree, and the due list it and the tools give.
// On the modern starter (Cast life 4), whose people and places are invented.

import { expect, test } from "bun:test";
import { calendarOf, formatClock } from "../../src/engine/calendar";
import type { LedgerEvent } from "../../src/shared/ledger";
import { needsOf } from "../../src/packs/castlife/core";
import { STARTER_WORLDS } from "../../src/packs/index";
import { timeDue } from "../../src/store/due";
import { worldState } from "../../src/store/world-state";
import { engine, play, SHIPPED_LAYOUT, SHIPPED_PART, testStore } from "./fixtures";

test("a pressing need is told by its name, its figure and its word, since when, and what meets it; never as it is kept", async () => {
  const makeWorld = STARTER_WORLDS["modern_slice_of_life"];
  if (!makeWorld) throw new Error("missing modern_slice_of_life starter world");
  const doc = makeWorld("modern_slice_of_life", "modern_slice_of_life");
  const ts = await testStore({ world: doc });
  try {
    const { store, s, revision } = ts;
    await s.createChat({ id: "c", revision });
    const pov = doc.pov;
    const start = (await s.headState("c")).state.world.clock;
    // He ate at the start: hunger is kept as met then ({v, t}); then a turn passed sixteen hours, and hunger presses.
    await play(s, "c", "m1", "He eats breakfast.", 1, engine({ type: "castlife.need", data: { entity: pov, need: "hunger", delta: -20, at: start, from: 20 } } as unknown as LedgerEvent));
    await play(s, "c", "m2", "Sixteen hours pass.", 2, engine({ type: "clock", minutes: 16 * 60, cause: "advance" } as unknown as LedgerEvent));
    const world = (await s.headState("c")).state.world;
    expect(world.entities[pov]?.fields.needs).toMatchObject({ hunger: { v: 0, t: start } });

    // The Needs view's own reading: hunger 64, pressing from 60 since fifteen hours after the meal.
    const ctx = store.env.registry.context(doc, world);
    const hunger = needsOf(ctx, pov).find((n) => n.need === "hunger");
    expect(hunger).toMatchObject({ value: 64, pressing: true, label: "hungry", since: start + 15 * 60 });
    const since = formatClock(calendarOf(doc), start + 15 * 60);

    // The tree an agent reads (the world state's horizon, world_query): the need in words, the record never.
    const tree = (await s.view("c")).print(`entity:${pov}`, 0, SHIPPED_PART) ?? "";
    expect(tree).toContain(`· needs: Hunger 64 of 100, so hungry since ${since}. Met by eating; from 80 it falls due when time passes.`);
    expect(tree).not.toMatch(/"v":|\{"hunger"/);

    // The due list: hunger reaching the point it falls due from, in the same words, by name; as the world state lists it too.
    const due = timeDue(store);
    const ahead = due.due((await s.headState("c")).state, { from: world.clock, to: world.clock + 6 * 60 }, null, 50).items.find((i) => i.kind === "need");
    expect(ahead?.words).toStartWith("Hunger 80 of 100, so hungry since");
    const next = await s.beginTurn({ chat: "c", kind: "normal" });
    const block = await worldState(s, { chat: "c", turn: next.id, layout: SHIPPED_LAYOUT, due, charsPerToken: 4 });
    expect(block.text).toContain(": need, Jordan Ellis (Hunger 80 of 100, so hungry since");
    expect(block.text).not.toMatch(/\{"need"|"line":/);
  } finally {
    await ts.close();
  }
});
