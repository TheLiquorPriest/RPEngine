import { describe, expect, test } from "bun:test";
import { countedOn, namedStretches, SCENE_WINDOW, stageAt, stagesAtOffThread } from "../../src/turn/stage";
import { writeStory } from "../../src/story/record";
import { StoreInputError } from "../../src/store";
import { CHAT, openTable, USER } from "../cast/rig";
import { engine, goTo, inventedWorld, POV } from "../store/fixtures";

describe("who is on stage at a turn (R-56)", () => {
  test("with no scene recorded, those the state places where the owner's character is are on stage, with the things there; the owner's character is not added", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const stage = await stageAt(t.store, USER, CHAT, turn.id);
    expect(stage).toMatchObject({ who: ["Bram"], place: "The Common Room", how: "owner" });
    expect(stage?.things).toEqual(expect.arrayContaining(["Satchel", "Knife", "Grey cloak"]));
  });

  test("with a scene open, its people and those the state places in its place are on stage, one it names who stands elsewhere included", async () => {
    const t = await openTable();
    const turn = await t.begin();
    await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { who: ["Bram"], place: "The Cellar" } }]));
    const stage = await stageAt(t.store, USER, CHAT, turn.id);
    expect(stage).toMatchObject({ who: ["Bram", "Odile"], place: "The Cellar", how: "scene" });
    expect(stage?.things).toEqual(["Cask of cider"]);
  });

  test("with no scene and no one else where the owner's character is, nobody is on stage and the stage says it was not recorded", async () => {
    const t = await openTable();
    const turn = await t.begin();
    // The chat's head before any state placed Bram elsewhere: move him to the cellar with the engine's own event.
    await t.writes.run(() => t.s.addChanges(turn.id, [{ lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "place", value: "cellar" } }]));
    expect(await stageAt(t.store, USER, CHAT, turn.id)).toMatchObject({ who: [], how: "none" });
    expect(countedOn((await stageAt(t.store, USER, CHAT, turn.id))!)).toMatchObject({ who: [], participants: ["Bram"] });
  });
});

describe("participation during the turn", () => {
  test("the owner moves between places, a visitor enters twice, and the final room stays separate", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const read = async () => countedOn((await stageAt(t.store, USER, CHAT, turn.id))!);
    expect((await read()).participants).toEqual(["Bram"]);
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("tam", "common_room"), goTo("tam", "market_square"), goTo(POV, "cellar"), goTo("tam", "cellar"), goTo("tam", "market_square"))));
    expect(await read()).toMatchObject({ participants: ["Bram", "Tam", "Odile"], who: ["Odile"], place: "The Cellar" });
    await t.tie(turn);
    const head = (await stageAt(t.store, USER, CHAT, null))!;
    expect(head.who).toEqual(["Odile"]);
    expect(countedOn(head).participants).toBeUndefined();
  });

  test("a named observer remains, a named departure settles once, and only entries at the exact scene count", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const writer = { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null };
    const [opened] = await t.writes.run(() => writeStory(t.store, writer, [{ part: "scene", item: null, value: { place: "The Cellar", who: ["Odile", "  ODILE ", "Hale", "Wren"] } }]));
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("tam", "lamp_ladle"), goTo("odile", "common_room"), goTo("bram", "cellar"), goTo("bram", "market_square"))));
    const stage = (await stageAt(t.store, USER, CHAT, turn.id))!;
    expect(stage.who).toEqual(["Hale", "Wren"]);
    expect(countedOn(stage)).toMatchObject({ participants: ["Odile", "Hale", "Wren", "Bram"], who: ["Hale", "Wren"] });
    await t.writes.run(() => writeStory(t.store, writer, [{ part: "scene", item: opened!.item, value: { who: ["Hale"], close: true } }]));
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("tam", "cellar"))));
    expect(countedOn((await stageAt(t.store, USER, CHAT, turn.id))!)).toMatchObject({ who: ["Odile"], how: "owner", participants: ["Odile", "Hale", "Wren", "Bram"] });
    await t.tie(turn);
    const next = await t.begin();
    expect(countedOn((await stageAt(t.store, USER, CHAT, next.id))!).participants).toEqual(["Odile"]);
  });

  test("roster revisions preserve earlier participants without counting stationary bystanders", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const writer = { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null };
    const [opened] = await t.writes.run(() => writeStory(t.store, writer, [{ part: "scene", item: null, value: { place: "The Cellar", who: ["Hale"] } }]));
    await t.writes.run(() => writeStory(t.store, writer, [{ part: "scene", item: opened!.item, value: { who: ["Bram"] } }, { part: "scene", item: opened!.item, value: { who: ["Hale"] } }]));
    const stage = (await stageAt(t.store, USER, CHAT, turn.id))!;
    expect(stage.who).toEqual(["Hale", "Odile"]);
    expect(countedOn(stage)).toMatchObject({ who: ["Hale"], participants: ["Hale", "Bram"] });
  });

  test("an unapplied move, a job's private movement and a secret visitor supply no evidence", async () => {
    const world = inventedWorld();
    world.entities.tam!.visibility = "secret";
    const t = await openTable(world);
    const turn = await t.begin();
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("odile", "common_room")), new Map([[0, { code: "missing_entity" }]])));
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("odile", "common_room")).map((c) => ({ ...c, job: "j-1" }))));
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("tam", "common_room"), goTo("tam", "cellar"), goTo("tam", "common_room"))));
    expect(countedOn((await stageAt(t.store, USER, CHAT, turn.id))!)).toMatchObject({ who: ["Bram"], participants: ["Bram"] });
  });

  test("a visit before the scene is recorded belongs to that place, and a second scene has its own roster", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const writer = { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null };
    await t.writes.run(() => t.s.addChanges(turn.id, engine(goTo("tam", "cellar"), goTo("tam", "market_square"))));
    await t.writes.run(() => writeStory(t.store, writer, [
      { part: "scene", item: null, value: { place: "The Cellar", who: ["Odile"], close: true } },
      { part: "scene", item: null, value: { place: "The Common Room", who: ["Hale"] } },
    ]));
    expect(countedOn((await stageAt(t.store, USER, CHAT, turn.id))!)).toMatchObject({ who: ["Hale"], participants: ["Tam", "Odile", "Hale"] });
  });

  test("a scene anchored to a future message never changes the stage at an earlier turn", async () => {
    const t = await openTable();
    const turn = await t.begin();
    await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { first: "m2", who: ["Hale"], place: "The Cellar" } }]));
    await t.tie(turn);
    const next = await t.play();
    const stages = await stagesAtOffThread(t.store, USER, CHAT, [turn.id, next.id]);
    expect(countedOn(stages.get(turn.id)!)).toMatchObject({ who: ["Bram"], participants: ["Bram"] });
    expect(countedOn(stages.get(next.id)!)).toMatchObject({ who: ["Hale"], participants: ["Hale"] });
  });

  test("an earlier swipe rebases the served reply and future movements do not reach either reading", async () => {
    const t = await openTable();
    const first = await t.begin();
    await t.writes.run(() => t.s.addChanges(first.id, engine(goTo(POV, "cellar"))));
    await t.tie(first);
    const sibling = await t.swipe();
    await t.tie(sibling, "Another route.");
    const later = await t.begin();
    await t.writes.run(() => t.s.addChanges(later.id, engine(goTo("tam", "cellar"), goTo("tam", "market_square"))));
    await t.tie(later);
    const read = async () => countedOn((await stagesAtOffThread(t.store, USER, CHAT, [later.id])).get(later.id)!);
    expect(await read()).toMatchObject({ who: ["Bram"], participants: ["Bram"] });
    await t.showSwipe(first);
    expect(await read()).toMatchObject({ who: ["Odile"], participants: ["Odile", "Tam"] });
    const served = (await t.s.path(CHAT)).find((entry) => entry.turn === later.id)!.node!;
    expect((await t.s.startOf(later.id, served)).state.world.entities[POV]!.fields.place).toBe("cellar");
    expect((await t.s.startOf(later.id)).state.world.entities[POV]!.fields.place).toBe("common_room");
    expect((await t.s.stateAt(later.id, served)).node).toBe(served);
    expect((await t.s.stateAt(later.id)).node).toBe(later.node);
    await expect(t.s.startOf(first.id, served)).rejects.toThrow(StoreInputError);
    await expect(t.s.stateAt(first.id, served)).rejects.toThrow(StoreInputError);
    expect(countedOn((await stageAt(t.store, USER, CHAT, first.id))!)).toMatchObject({ who: ["Odile"], participants: ["Bram", "Odile"] });
    await t.showSwipe(sibling);
    expect(await read()).toMatchObject({ who: ["Bram"], participants: ["Bram"] });
  });
});

describe("the part of the open scene an agent is handed", () => {
  /** A chat of three exchanges (m0 to m5) whose scene opens with the second, at m2. */
  async function sceneAtTwo() {
    const t = await openTable();
    await t.play();
    const turn = await t.begin();
    await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { title: "The cellar" } }]));
    await t.tie(turn);
    await t.play();
    return t;
  }
  const hide = async (t: Awaited<ReturnType<typeof sceneAtTwo>>, ...at: number[]): Promise<void> => {
    for (const i of at) t.shown[i] = { ...t.shown[i]!, hidden: true };
    await t.writes.run(() => t.s.sync(CHAT, t.shown));
  };

  test("starts at the first message the prompt holds where he hid the messages the scene opened with, whether the window cut nothing or cut inside them", async () => {
    const t = await sceneAtTwo();
    expect(await namedStretches(t.store, USER, CHAT, null)).toEqual({ scene: { from: 2, to: 6 }, [SCENE_WINDOW]: { from: 2, to: 6 } });
    await hide(t, 2, 3);
    expect(await namedStretches(t.store, USER, CHAT, null)).toEqual({ scene: { from: 2, to: 6 }, [SCENE_WINDOW]: { from: 4, to: 6 } });
    // The window's cut lay on the first of them: the prompt began after the hidden ones all the same.
    expect((await namedStretches(t.store, USER, CHAT, null, "m2"))[SCENE_WINDOW]).toEqual({ from: 4, to: 6 });
    // Hidden messages before the scene change nothing of it.
    await hide(t, 0);
    expect((await namedStretches(t.store, USER, CHAT, null))[SCENE_WINDOW]).toEqual({ from: 4, to: 6 });
  });

  test("keeps a message he hid further in, and is empty where every message of the scene is hidden", async () => {
    const t = await sceneAtTwo();
    await hide(t, 3);
    expect((await namedStretches(t.store, USER, CHAT, null))[SCENE_WINDOW]).toEqual({ from: 2, to: 6 });
    await hide(t, 2, 4, 5);
    expect((await namedStretches(t.store, USER, CHAT, null))[SCENE_WINDOW]).toEqual({ from: 6, to: 6 });
  });
});
