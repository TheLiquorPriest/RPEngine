// A character's session on its sheet, as its routes answer it: the session that plays it, where it stands as the harness's view of the
// chat's standing sessions has it (his pause and a parked character kept apart, none opened yet), its window, what waits for it and its
// last work as the panel reads them, its settings from the sheet and the casting, the profiles by name; and the profile it runs on
// written at the chat's level as the Settings page writes a setting, `~` there where his own file names one for the session; and the
// views of those on stage, which no agent that plays someone is given. Every name and every word here is made up.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StandingView } from "../../src/shared/host-contracts";
import { harnessSettings } from "../../src/app/setting-list";
import { settingsService } from "../../src/app/settings-routes";
import { castArea, type CastTakes } from "../../src/cast/area";
import { CAST_SETTINGS } from "../../src/cast/kit";
import { addCharacter, castingItemId, setSheetSetting } from "../../src/cast/record";
import type { CastRoutesDeps } from "../../src/cast/routes";
import { type CastSessionShown, sessionRoutes } from "../../src/cast/session-routes";
import { Lines, SHIPPED_GUIDANCE, shippedTexts } from "../../src/iface/texts";
import { callRoute } from "../app/call";
import { CHAT, openTable, type Table, USER } from "./rig";

const LINES = Lines.parse(readFileSync(join(SHIPPED_GUIDANCE, ".prompts", "cast-answers.md"), "utf8"), "cast-answers.md");

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** The sheet's session over a table, the harness's sessions standing in, and the settings in a global and a chat file of a folder of its own. */
function pageOn(t: Table, views: StandingView[]) {
  const dir = mkdtempSync(join(tmpdir(), "rpe-cast-session-"));
  dirs.push(dir);
  const global = join(dir, "RPE-global.yml");
  const chat = join(dir, "RPE-chat.yml");
  writeFileSync(global, "profiles:\n  quick:\n    '*':\n      effort: low\n  deep:\n    '*':\n      effort: high\n");
  const configs = settingsService({
    settings: [...harnessSettings([
      { key: "standing.<key>.profile", takes: { type: "text" }, perConnection: false, default: null, orNone: true },
      { key: "profiles.<profile>.<selector>.effort", takes: { type: "text" }, levels: ["global"], perConnection: false, default: null },
    ]), ...CAST_SETTINGS],
    levels: async () => [
      { level: "global", file: "RPE-global.yml", disk: global },
      { level: "chat", file: "RPE.yml", disk: chat },
    ],
    everyLevel: async () => [],
    connections: async () => [],
    definitions: async () => [],
    facts: () => [],
  });
  const deps: CastRoutesDeps = { store: t.store, writes: t.writes, files: () => shippedTexts(), settings: async () => ({}), onStage: async () => new Map(), sources: t.shelf.reader, changed: () => undefined, jobs: async () => [] };
  const [get, put] = sessionRoutes({
    ...deps,
    standing: async () => views,
    definitions: async () => [
      { name: "character", tier: "cast", lane: "cast" },
      { name: "ensemble", tier: "cast" },
    ],
    configs: () => configs,
  });
  return {
    global,
    chat,
    session: async (character: string): Promise<CastSessionShown> => await callRoute(get, { params: { chat: CHAT, character }, query: {}, user: USER }),
    profile: async (character: string, profile: string | null): Promise<CastSessionShown> => await callRoute(put, { params: { chat: CHAT, character }, body: { profile }, user: USER }),
  };
}

const view = (key: string, more: Partial<StandingView> = {}): StandingView => ({ key, session: `s-${key}`, definition: key.split(":")[0] ?? key, state: "idle", stretches: 0, waiting: { words: 0, payloads: 0 }, ...more });

describe("a character's session on its sheet", () => {
  test("it says who plays the character and where its session stands, as the harness views it, with its settings and the profiles by name", async () => {
    const t = await openTable();
    const wren = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 1))).id;
    const bram = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1))).id;
    const odile = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Odile", 1))).id;
    await t.play([
      { character: wren, part: "casting", item: castingItemId(wren), value: { as: "principal" } },
      { character: bram, part: "casting", item: castingItemId(bram), value: { as: "supporting", group: "The Mill Hands" } },
      { character: odile, part: "casting", item: castingItemId(odile), value: { as: "principal", parked: true } },
    ]);
    await t.writes.run((db) => setSheetSetting(db, USER, CHAT, wren, "line", true, 2));
    await t.writes.run((db) => setSheetSetting(db, USER, CHAT, wren, "offscreen", "told", 2));
    const last = { stretch: "st-4", turn: "turn-9", status: "done" as const, began: 10, ended: 12, usage: { calls: 3, input: 14_000, cacheRead: 0, cacheWrite: 0, output: 820 }, words: "She keeps the pole across her knees." };

    const before = pageOn(t, []);
    expect(await before.session("Wren")).toEqual({
      key: `character:${wren}`,
      definition: "character",
      tier: "cast",
      lane: "cast",
      state: "not opened",
      window: null,
      inbox: { words: 0, payloads: 0 },
      last: null,
      settings: { profile: null, line: true, offscreen: "told", group: null, parked: false },
      profiles: ["deep", "quick"],
    });
    // A supporting character of a group is played by its group's ensemble; a parked principal with no session open rests.
    expect(await before.session("Bram")).toMatchObject({ key: "ensemble:the-mill-hands", definition: "ensemble", tier: "cast", lane: null, state: "not opened", settings: { group: "The Mill Hands", parked: false } });
    expect(await before.session("Odile")).toMatchObject({ key: `character:${odile}`, state: "resting", settings: { parked: true } });

    const after = pageOn(t, [
      view(`character:${wren}`, { state: "working", stretches: 4, last, window: { tokens: 12_400, of: 200_000 }, waiting: { words: 2, payloads: 1 }, live: true }),
      view("ensemble:the-mill-hands", { stretches: 1 }),
      view(`character:${odile}`, { state: "paused" }),
    ]);
    expect(await after.session("Wren")).toMatchObject({
      state: "working",
      window: { tokens: 12_400, of: 200_000 },
      inbox: { words: 2, payloads: 1 },
      last: { stretch: "st-4", turn: "turn-9", job: null, status: "done", began: 10, ended: 12, calls: 3, tokensIn: 14_000, tokensOut: 820, text: "She keeps the pole across her knees." },
    });
    expect((await after.session("Bram")).state).toBe("idle");
    // His pause stands over her parking: the two are kept apart.
    expect((await after.session("Odile")).state).toBe("paused");
    await t.play([{ character: bram, part: "casting", item: castingItemId(bram), value: { parked: true } }]);
    expect(await after.session("Bram")).toMatchObject({ state: "idle", settings: { parked: true } });
    await expect(after.session("Nobody")).rejects.toMatchObject({ status: 404, message: LINES.line("no_character", { who: "Nobody" }) });
  });

  test("its profile is written at the chat's level by its key; none of its own sets ~ there only where his own file names one for it", async () => {
    const t = await openTable();
    const wren = (await t.writes.run((db) => addCharacter(db, USER, CHAT, "Wren", 1))).id;
    await t.play([{ character: wren, part: "casting", item: castingItemId(wren), value: { as: "principal" } }]);
    const page = pageOn(t, []);
    expect((await page.profile("Wren", "deep")).settings.profile).toBe("deep");
    expect(readFileSync(page.chat, "utf8")).toContain(`character:${wren}`);
    expect((await page.session(wren)).settings.profile).toBe("deep");
    // Taken back with his own file naming none: the chat's key goes, and the file holds nothing of it.
    expect((await page.profile("Wren", null)).settings.profile).toBeNull();
    expect(readFileSync(page.chat, "utf8")).not.toContain("standing");
    // His own file names one for every chat: none of its own here is set to none (`~`, which the writer writes `null`) at the chat's level.
    writeFileSync(page.global, `${readFileSync(page.global, "utf8")}standing:\n  "character:${wren}":\n    profile: quick\n`);
    expect((await page.session("Wren")).settings.profile).toBe("quick");
    expect((await page.profile("Wren", null)).settings.profile).toBeNull();
    expect(readFileSync(page.chat, "utf8")).toContain("profile: null");
  });
});

describe("those on stage, by cast:stage(…)", () => {
  test("an agent that plays a character or a group is given nothing by it; a name that is not it is left to the others", async () => {
    const views = castArea(() => ({}) as CastTakes).fills?.views;
    const scope = { user: USER, chat: CHAT, session: "s-1", turn: "turn-1" };
    expect(await views?.(scope, { id: "a-1", definition: "character", plays: "c-1" }, "cast:stage(role, base)")).toBe("");
    expect(await views?.(scope, { id: "a-2", definition: "ensemble", plays: "the-mill-hands" }, "cast:stage(role)")).toBe("");
    expect(await views?.(scope, { id: "a-3", definition: "gm" }, "cast:Stage(role)")).toBeNull();
    expect(await views?.(scope, { id: "a-3", definition: "gm" }, "cast:self(role)")).toBeNull();
  });
});
