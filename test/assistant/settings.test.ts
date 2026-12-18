// The Assistant's `settings` family: a talk of a chat and a talk of no chat are each offered settings_read and settings_set, and the
// tools read and write what the Settings page's routes read and write, at the global level, a character's and a chat's; a refusal
// is RPE's words and writes nothing; a tool that needs a chat in a thread of none is answered by the kit. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { SettingsReply } from "../../src/app";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);
  return b;
}

/** A setting the three levels may set. */
const KEY = "worldState.tokens";

/** What the Settings page's route says of the key, for a chat's levels or the shared ones. */
async function pageValue(b: TurnBed, chat: string | null): Promise<{ value: JsonValue; from: string | null; set: [string, JsonValue][] }> {
  const page = await b.page<SettingsReply>("GET", `/api/v1/settings${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  const found = page.body.settings.find((s) => s.key === KEY);
  if (found === undefined) throw new Error(`${KEY} is not listed`);
  return { value: found.value, from: found.from, set: found.set.map((at) => [at.level, at.value]) };
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** The settings an answer carried, each an object. */
function settingsOf(answer: ToolResult | undefined): JsonObject[] {
  const list = held(answer).settings;
  if (!Array.isArray(list)) throw new Error("the answer carried no settings");
  return list.map((item) => {
    if (!isObject(item)) throw new Error("a setting is not an object");
    return item;
  });
}

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

test("a talk of a chat and a talk of no chat each find settings_read and settings_set in the settings family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    expect(offer.family("settings_read")).toBe("settings");
    expect(offer.family("settings_set")).toBe("settings");
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("settings_set");
});

test("settings_read gives what the Settings page gives: a setting whole, found by its key, the start of keys or words, and the index with none", async () => {
  const b = await bed();
  const shared = await b.page<SettingsReply>("GET", "/api/v1/settings");
  const page = shared.body.settings.find((s) => s.key === KEY);
  expect(page).toBeDefined();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    // The level is the thread's (the chat's levels in a talk of a chat, the shared ones in a talk of none); global reads the shared levels anywhere.
    const answer = await offer.call("settings_read", { key: KEY, level: "global" });
    expect(answer?.error).toBeUndefined();
    expect(linesOf(answer)).toEqual(["1 setting matched, each whole, with the value in force and the level that decides it."]);
    expect(held(answer).chat).toBeNull();
    expect(settingsOf(answer)).toEqual([expect.objectContaining({ key: KEY, name: page?.name, value: page?.value, default: page?.default, from: page?.from, takes: page?.takesWords, effect: page?.effectWords })]);
    // The start of keys and words find the same setting among others.
    const prefix = settingsOf(await offer.call("settings_read", { key: "worldState.", level: "global" })).map((s) => s.key);
    expect(prefix).toEqual(shared.body.settings.filter((s) => s.key.startsWith("worldState.")).map((s) => s.key));
    expect(prefix).toContain(KEY);
    expect(settingsOf(await offer.call("settings_read", { find: "WORLDSTATE TOKENS", level: "global" })).map((s) => s.key)).toContain(KEY);
    // With neither, the index: every setting by key, name and value, and the page's sections.
    const index = await offer.call("settings_read", { level: "global" });
    expect(linesOf(index)).toEqual([`${shared.body.settings.length} settings, each by its key, name and value, with the sections of the Settings page. Give a key, the start of keys or words to find, and each is read whole.`]);
    expect(held(index).sections).toHaveLength(shared.body.sections.length);
    expect(settingsOf(index).map((s) => [s.key, s.value])).toEqual(shared.body.settings.map((s) => [s.key, s.value]));
    // Nothing matches: said, with no setting.
    expect(linesOf(await offer.call("settings_read", { find: "zzzz-no-such" }))[0]).toStartWith("No setting matches.");
  }
  // In a talk of a chat the thread's chat is the default level: the chat's levels are read.
  const ofChat = await (await talkOffer(b, TALK_OF_CHAT)).call("settings_read", { key: KEY });
  expect(held(ofChat).chat).toBe(CHAT);
});

test("settings_set writes the global, the character's and the chat's level as the Settings page does, says before and after, and names what it changed", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const before = await pageValue(b, CHAT);
  const set = async (args: Record<string, JsonValue>): Promise<ToolResult | undefined> => {
    const answer = await offer.call("settings_set", { key: KEY, ...args });
    expect({ args, error: answer?.error }).toEqual({ args, error: undefined });
    return answer;
  };

  const global = await set({ value: 3000, level: "global" });
  expect(await pageValue(b, CHAT)).toEqual({ value: 3000, from: "global", set: [["global", 3000]] });
  expect(linesOf(global)[0]).toStartWith(`${KEY} is written at the global level. It was ${JSON.stringify(before.value)} and is now 3000, decided by the global level.`);
  expect(dataOf(global)).toEqual([expect.objectContaining({ key: KEY, level: "global", before: before.value, after: 3000, from: "global" }), { receipt: { changed: [`global:${KEY}`], changes: [] } }]);
  expect(receiptOf(global)).toEqual({ changed: [`global:${KEY}`], changes: [] });

  // The character's level, then this chat's (the thread's chat and level are the defaults), the nearer standing over the farther.
  await set({ value: 2500, level: "character" });
  expect(await pageValue(b, CHAT)).toEqual({ value: 2500, from: "character", set: [["global", 3000], ["character", 2500]] });
  const chat = await set({ value: 2000 });
  expect(await pageValue(b, CHAT)).toEqual({ value: 2000, from: "chat", set: [["global", 3000], ["character", 2500], ["chat", 2000]] });
  expect(held(chat)).toMatchObject({ level: "chat", chat: CHAT, before: 2500, after: 2000, from: "chat" });

  // null takes the key away at that level, which is how a setting is put back.
  await set({ value: null });
  await set({ value: null, level: "character" });
  expect(await pageValue(b, CHAT)).toEqual({ value: 3000, from: "global", set: [["global", 3000]] });
  await set({ value: null, level: "global" });
  expect(await pageValue(b, CHAT)).toEqual(before);
});

test("a refusal is RPE's words and writes nothing; a tool that needs a chat, in a talk of none, is answered by the kit", async () => {
  const b = await bed();
  const before = await pageValue(b, null);
  const offer = await talkOffer(b, TALK_OF_NONE);
  for (const [args, why] of [
    [{ key: "no.such.setting", value: 1 }, 'RPE reads no setting "no.such.setting".'],
    [{ key: KEY, value: "plenty" }, KEY],
    [{ key: KEY, level: "shipped", value: 3000 }, "The shipped file is never written"],
    [{ key: KEY }, "Send the setting's"],
    [{ key: KEY, none: true }, `${KEY} takes no ~`],
  ] as const) {
    const answer = await offer.call("settings_set", args);
    expect({ args, error: answer?.error }).toEqual({ args, error: true });
    const said = linesOf(answer);
    expect(said).toHaveLength(1);
    expect(said[0]).toStartWith("RPE did not do it, and nothing was changed: ");
    expect(said[0]).toContain(why);
    expect(receiptOf(answer)).toBeUndefined();
  }
  // At the chat's or the character's level a talk of no chat must name the chat: the kit says so, and nothing is written.
  for (const level of ["chat", "character"]) {
    const answer = await offer.call("settings_set", { key: KEY, value: 2000, level });
    expect(answer?.error).toBe(true);
    expect(linesOf(answer)[0]).toStartWith("settings_set works on a chat");
  }
  expect(await pageValue(b, null)).toEqual(before);
  // Naming the chat is enough: the talk of no chat then writes that chat's level.
  const named = await offer.call("settings_set", { key: KEY, value: 2100, level: "chat", chat: CHAT });
  expect(named?.error).toBeUndefined();
  expect(await pageValue(b, CHAT)).toEqual({ value: 2100, from: "chat", set: [["chat", 2100]] });
});
