import { describe, expect, test } from "bun:test";
import { namedStretches, SCENE_WINDOW, stageAt } from "../../src/turn/stage";
import { writeStory } from "../../src/story/record";
import { CHAT, openTable, USER } from "../cast/rig";

describe("who is on stage at a turn (R-56)", () => {
  test("with no scene recorded, those the state places where the owner's character is are on stage, with the things there; the owner's character is not added", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const stage = stageAt(t.store, USER, CHAT, turn.id);
    expect(stage).toMatchObject({ who: ["Bram"], place: "The Common Room", how: "owner" });
    expect(stage?.things).toEqual(expect.arrayContaining(["Satchel", "Knife", "Grey cloak"]));
  });

  test("with a scene open, its people and those the state places in its place are on stage, one it names who stands elsewhere included", async () => {
    const t = await openTable();
    const turn = await t.begin();
    await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { who: ["Bram"], place: "The Cellar" } }]));
    const stage = stageAt(t.store, USER, CHAT, turn.id);
    expect(stage).toMatchObject({ who: ["Bram", "Odile"], place: "The Cellar", how: "scene" });
    expect(stage?.things).toEqual(["Cask of cider"]);
  });

  test("with no scene and no one else where the owner's character is, nobody is on stage and the stage says it was not recorded", async () => {
    const t = await openTable();
    const turn = await t.begin();
    // The chat's head before any state placed Bram elsewhere: move him to the cellar with the engine's own event.
    await t.writes.run(() => t.s.addChanges(turn.id, [{ lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "place", value: "cellar" } }]));
    expect(stageAt(t.store, USER, CHAT, turn.id)).toMatchObject({ who: [], how: "none" });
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
    expect(namedStretches(t.store, USER, CHAT, null)).toEqual({ scene: { from: 2, to: 6 }, [SCENE_WINDOW]: { from: 2, to: 6 } });
    await hide(t, 2, 3);
    expect(namedStretches(t.store, USER, CHAT, null)).toEqual({ scene: { from: 2, to: 6 }, [SCENE_WINDOW]: { from: 4, to: 6 } });
    // The window's cut lay on the first of them: the prompt began after the hidden ones all the same.
    expect(namedStretches(t.store, USER, CHAT, null, "m2")[SCENE_WINDOW]).toEqual({ from: 4, to: 6 });
    // Hidden messages before the scene change nothing of it.
    await hide(t, 0);
    expect(namedStretches(t.store, USER, CHAT, null)[SCENE_WINDOW]).toEqual({ from: 4, to: 6 });
  });

  test("keeps a message he hid further in, and is empty where every message of the scene is hidden", async () => {
    const t = await sceneAtTwo();
    await hide(t, 3);
    expect(namedStretches(t.store, USER, CHAT, null)[SCENE_WINDOW]).toEqual({ from: 2, to: 6 });
    await hide(t, 2, 4, 5);
    expect(namedStretches(t.store, USER, CHAT, null)[SCENE_WINDOW]).toEqual({ from: 6, to: 6 });
  });
});
