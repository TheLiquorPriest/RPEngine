// A setting at a character's level (item 5, C5): the character's folder has a config file of its own, `RPE.yml`, between the user's
// `RPE-global.yml` and a chat's `RPE.yml`. The Settings route lists the level beside the others, writes it as it writes the others
// (a chat of the character naming it), and the value in force is the nearest of the three: a chat's over its character's, its
// character's over the user's, key by key, in the route's reply and as a turn reads it through the agents' view. Played on the
// composed RPE over the stand-in Lumiverse, on a data folder of the test's own. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { SettingsReply, SettingView } from "../../src/app/settings-routes";
import { CHARACTER_CONFIG, CHATS_FOLDER } from "../../src/tree";
import { NO_SESSION, turnSettings } from "../../src/turn";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A bed whose chat has had one turn, so that it and its character have their folders. */
async function playedBed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [replying("The tide turns.")] });
  beds.push(b);
  b.host.send(CHAT, "I watch the harbour.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
  return b;
}

/** A call to the settings routes as the Settings page makes it. */
async function settings<T = SettingsReply>(b: TurnBed, method: "GET" | "PUT", query: string, body?: unknown): Promise<{ status: number; body: T }> {
  const token = (await b.app.auth.mintPageToken(USER, "extension")).token;
  const res = await fetch(`${b.listening.url}/api/v1/settings${query}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T };
}

const KEY = "worldState.tokens";

test("the character's level is listed beside the others and a write there is a key in its own RPE.yml, in the settings' own order of levels", async () => {
  const b = await playedBed();
  const folders = await b.turns.chats.folders(USER, CHAT);
  if (folders === null) throw new Error("the chat is not placed");
  const disk = join(b.app.paths.files, CHATS_FOLDER, folders.character, CHARACTER_CONFIG);

  const before = await settings(b, "GET", `?chat=${CHAT}`);
  expect(before.body.files.map((f) => [f.level, f.file])).toEqual([
    ["shipped", "@shipped/RPE-global.yml"],
    ["global", "@global/RPE-global.yml"],
    ["character", "@character/RPE.yml"],
    ["chat", "RPE.yml"],
  ]);
  expect(before.body.settings.find((s) => s.key === KEY)?.levels).toEqual(["global", "character", "chat"]);

  const put = async (body: Record<string, unknown>): Promise<SettingView> => {
    const answer = await settings(b, "PUT", "", body);
    expect({ body, status: answer.status }).toEqual({ body, status: 200 });
    const found = answer.body.settings.find((s) => s.key === KEY);
    if (found === undefined) throw new Error(`${KEY} is not listed`);
    return found;
  };
  const shown = (s: SettingView) => ({ value: s.value, from: s.from, set: s.set.map((at) => [at.level, at.value]) });

  // Each level in turn, the nearer standing over the farther.
  expect(shown(await put({ level: "global", key: KEY, value: 3000 }))).toEqual({ value: 3000, from: "global", set: [["global", 3000]] });
  const character = await put({ level: "character", chat: CHAT, key: KEY, value: 2500 });
  expect(shown(character)).toEqual({ value: 2500, from: "character", set: [["global", 3000], ["character", 2500]] });
  expect(character.file).toBe("@character/RPE.yml");
  expect(await Bun.file(disk).text()).toContain("2500");
  expect(shown(await put({ level: "chat", chat: CHAT, key: KEY, value: 2000 }))).toEqual({ value: 2000, from: "chat", set: [["global", 3000], ["character", 2500], ["chat", 2000]] });

  // A turn reads the same merge through the agents' view, at each step as the nearest level changes.
  const scope = { user: USER, chat: CHAT, session: NO_SESSION };
  const read = async (): Promise<number> => (await turnSettings(b.turns.files, scope, b.turns.env.log)).worldState.budget;
  expect(await read()).toBe(2000);
  expect(shown(await put({ level: "chat", chat: CHAT, key: KEY, value: null }))).toEqual({ value: 2500, from: "character", set: [["global", 3000], ["character", 2500]] });
  expect(await read()).toBe(2500);
  expect(shown(await put({ level: "character", chat: CHAT, key: KEY, value: null }))).toEqual({ value: 3000, from: "global", set: [["global", 3000]] });
  expect(await read()).toBe(3000);

  // For no chat there is no character: the levels every chat shares.
  const shared = await settings(b, "GET", "");
  expect(shared.body.files.map((f) => f.level)).toEqual(["shipped", "global"]);
});

test("a write at the character's level names a chat of it, and is refused in RPE's words where it does not", async () => {
  const b = await playedBed();
  const refused = async (body: Record<string, unknown>): Promise<string> => {
    const answer = await settings<{ error: string }>(b, "PUT", "", body);
    expect(answer.status).toBe(400);
    return answer.body.error;
  };
  expect(await refused({ level: "character", key: KEY, value: 2500 })).toBe('Name a chat of the character whose level this is: "chat": "<its id>".');
  expect(await refused({ level: "character", chat: CHAT, key: "server.address", value: "0.0.0.0" })).toBe("server.address is read from the global level alone.");
  expect(await refused({ level: "shipped", chat: CHAT, key: KEY, value: 2500 })).toBe("The shipped file is never written: set the value at the global level, a character's or a chat's.");
});
