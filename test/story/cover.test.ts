import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Guidance, loadGuidance } from "../../src/app/guidance";
import type { FactValue } from "../../src/shared/host-contracts";
import { guidanceFiles } from "../tree/fixtures";
import { STORY_FACT_DEFS, storyCoverage, storyFacts } from "../../src/story/index";
import { historyWindow, WINDOW_DEFAULTS, type WindowSettings } from "../../src/story/window/index";
import { CHAT, openTable, type Table, USER } from "./rig";

const GUIDANCE = resolve(import.meta.dir, "../../guidance");
const SCOPE = { user: USER, chat: CHAT, session: "s-1" };
const NAMES = ["history.leaving.uncovered", "history.unsummarized"];

let dir = "";
let guidance: Guidance;

beforeAll(async () => {
  // The shipped rule and the file it needs, as the shipped level of a folder host.
  dir = mkdtempSync(join(tmpdir(), "rpe-story-cover-"));
  mkdirSync(join(dir, "files", "defaults", ".rules"), { recursive: true });
  copyFileSync(join(GUIDANCE, ".rules", "history-leaving.md"), join(dir, "files", "defaults", ".rules", "history-leaving.md"));
  copyFileSync(join(GUIDANCE, "chat-defaults", "TURN.md"), join(dir, "files", "defaults", "TURN.md"));
  mkdirSync(join(dir, "files", "chats", "hero", CHAT), { recursive: true });
  mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
  await Bun.write(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "hero" }));
  const files = guidanceFiles(dir, USER);
  guidance = loadGuidance(files, SCOPE);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Ten messages: 0 and 1 with nothing recorded; a beat at 3 (its turn's reply) and none at 2; the
 * scene "The ford" from 4 to 7, with a beat at 5, closed with its summary; 8 and 9 with nothing.
 */
async function tenMessages(): Promise<Table> {
  const t = await openTable();
  await t.play();
  await t.play([{ part: "beat", item: null, value: { text: "Wren pays the toll." } }]);
  await t.play([
    { part: "scene", item: null, value: { title: "The ford" } },
    { part: "beat", item: null, value: { text: "Wren fords the river." } },
  ]);
  const ford = (await t.record()).of("scene")[0]?.id ?? "";
  await t.play([{ part: "scene", item: ford, value: { close: true, summary: "Wren crosses the ford, soaked." } }]);
  await t.play();
  return t;
}

const settings = (over: Partial<WindowSettings>): WindowSettings => ({ ...WINDOW_DEFAULTS, ...over });

async function factsAt(t: Table, window: WindowSettings, hiddenReadable = false): Promise<Record<string, FactValue>> {
  return storyFacts({ store: t.store, history: async () => ({ window, hiddenReadable }) }).read(SCOPE, NAMES);
}

/** Hides the messages named, as the player hides them in Lumiverse. */
async function hide(t: Table, ids: readonly string[]): Promise<void> {
  for (const m of t.shown) if (ids.includes(m.id)) m.hidden = true;
  await t.writes.run(() => t.s.sync(CHAT, t.shown));
}

const range = (from: number, to: number) => ({ range: { ".": [from, to], from, to } });

describe("what the story record covers", () => {
  test("a stretch with no beats is not covered; one with beats and no summary is unsummarized; a scene with its summary covers all it spans", async () => {
    const t = await tenMessages();
    const point = { store: t.store, user: USER, chat: CHAT, turn: null };
    const now = await storyCoverage(point);
    expect([...now.covered].sort()).toEqual(["m2", "m3", "m4", "m5", "m6", "m7"]);
    expect([...now.unsummarized].sort()).toEqual(["m2", "m3"]);

    // Told from the records on the path: deleting the turn that summarized the scene takes its covering with it.
    await t.remove(4);
    const after = await storyCoverage(point);
    expect([...after.covered].sort()).toEqual(["m2", "m3", "m4", "m5"]);
    expect([...after.unsummarized].sort()).toEqual(["m2", "m3", "m4", "m5"]);
  });

  test("the player's message takes the marks of the covered reply after it; one whose reply is not covered, and the newest with no reply, are not covered", async () => {
    const t = await tenMessages();
    await t.begin();
    const { stretches } = await storyCoverage({ store: t.store, user: USER, chat: CHAT, turn: null });
    expect(stretches.map((s) => [s.from, s.to, s.covered, s.beats, s.summarized])).toEqual([
      [0, 1, false, false, false],
      [2, 3, true, true, false],
      [4, 5, true, true, true],
      [6, 7, true, false, true],
      [8, 10, false, false, false],
    ]);
  });

  test("history.leaving.uncovered counts what is about to leave the prompt uncovered, and history.unsummarized what has left with beats and no summary, each with its range", async () => {
    const t = await tenMessages();
    expect(STORY_FACT_DEFS.map((d) => [d.name, d.fields])).toEqual([
      ["history.leaving.uncovered", ["range"]],
      ["history.unsummarized", ["range"]],
    ]);

    // The latest 9 in the prompt: 1 to 9. One exchange on, the latest 9 are 3 to 11, so 1 and 2 leave; 2 is covered by its reply's beat.
    expect(await factsAt(t, settings({ size: 9 }))).toEqual({
      "history.leaving.uncovered": { count: 1, fields: range(1, 1) },
      "history.unsummarized": { count: 0 },
    });
    // The latest 6: 4 to 9 in the prompt; 0 to 3 left out, of which 2 and 3 have a beat and no summary. 4 and 5 leave next, covered.
    expect(await factsAt(t, settings({ size: 6 }))).toEqual({
      "history.leaving.uncovered": { count: 0 },
      "history.unsummarized": { count: 2, fields: range(2, 3) },
    });
    // With a step, nothing leaves while the window holds the size and the step, both ends (R-95): twelve messages under 7 and a step
    // of 5 stay whole; under 6 and a step of 5 the twelfth cuts it back to six, and six leave at once, 0 and 1 uncovered.
    expect((await factsAt(t, settings({ size: 7, step: 5 })))["history.leaving.uncovered"]).toEqual({ count: 0 });
    expect((await factsAt(t, settings({ size: 6, step: 5 })))["history.leaving.uncovered"]).toEqual({ count: 2, fields: range(0, 1) });
  });

  test("a hidden message never counts toward the window's size; where agents may read hidden messages, what was hidden before the first message the prompt holds is out of it", async () => {
    const t = await tenMessages();
    // 8 hidden: nine count, all of them under 9, so the prompt holds them all. One exchange on, eleven count: 0 and 1 leave, neither covered.
    await hide(t, ["m8"]);
    expect(await factsAt(t, settings({ size: 9 }))).toEqual({
      "history.leaving.uncovered": { count: 2, fields: range(0, 1) },
      "history.unsummarized": { count: 0 },
    });
    // 0 to 5 hidden as well: three count, and the window of 6 cuts nothing. Where agents may read hidden messages, the prompt holds 6
    // first, so 2 and 3 (beats, no summary) are out of it; where they may not, nothing is.
    await hide(t, ["m0", "m1", "m2", "m3", "m4", "m5"]);
    expect(await factsAt(t, settings({ size: 6 }), true)).toEqual({
      "history.leaving.uncovered": { count: 0 },
      "history.unsummarized": { count: 2, fields: range(2, 3) },
    });
    expect((await factsAt(t, settings({ size: 6 }), false))["history.unsummarized"]).toEqual({ count: 0 });
  });

  test("the window's hold keeps what the record does not cover, up to its cap, and what passes the cap is counted as leaving", async () => {
    const t = await tenMessages();
    const path = (await t.s.path(CHAT)).map((m, index) => ({ id: m.message, index }));
    const { covered } = await storyCoverage({ store: t.store, user: USER, chat: CHAT, turn: null });

    // The latest 6, held back as far as 40 more: 0 is not covered, so the prompt keeps everything.
    const held = settings({ size: 6, hold: { on: true, cap: 40 } });
    expect(historyWindow(path, held, covered).first).toBeNull();
    expect(await factsAt(t, held)).toEqual({ "history.leaving.uncovered": { count: 0 }, "history.unsummarized": { count: 0 } });

    // Held back at most 3 more: the prompt keeps 1 to 9. One exchange on, 2 to 5 are covered and let go, and 1 passes the cap.
    const capped = settings({ size: 6, hold: { on: true, cap: 3 } });
    expect(historyWindow(path, capped, covered).first).toEqual({ id: "m1", index: 1 });
    expect((await factsAt(t, capped))["history.leaving.uncovered"]).toEqual({ count: 1, fields: range(1, 1) });
  });
});
