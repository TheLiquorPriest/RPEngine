// The Assistant's `quests_desk` family: a talk of a chat is offered the Quests page's tools, and each calls what the page's routes call: the
// player's journal, the chat's quests in brief a page at a time, and one quest in full by its id or its name; what the story refuses is told in
// the story's own words. Played through the stand-in Lumiverse over a chat that plays a starter world. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { CHAT, openTurnBed, playsWorld, replying, type TurnBed } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const NAMES = ["journal_read", "quests_list", "quest_read"];

/** A bed whose chat plays a starter world. */
async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [replying("The lake goes quiet.")] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  return b;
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

interface Page {
  items: { id: string; name: string }[];
  next: string | null;
}

test("a talk of a chat finds the three Quests tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "quests_desk" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("quests_list", {}))[0]).toStartWith("quests_list works on a chat");
});

test("journal_read gives the player's journal as the page does, at a pointer", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const viaPage = (await b.page<{ open: number; quests: JsonValue[] }>("GET", `/api/v1/chats/${CHAT}/journal`)).body;

  // The whole journal is more than one answer holds: its outline, to read further into by a pointer.
  const journal = await offer.call("journal_read", {});
  expect(journal?.error).toBeUndefined();
  expect(held(journal).outline).toEqual({ chat: { text: CHAT.length }, turn: null, open: viaPage.open, quests: { list: viaPage.quests.length } } as never);
  expect(linesOf(journal)[0]).toStartWith("What is at the top is ");
  expect(held(await offer.call("journal_read", { at: "/quests/0" }))).toEqual({ chat: CHAT, at: "/quests/0", value: viaPage.quests[0] as never });
  expect(linesOf(await offer.call("journal_read", { at: "/quests/0" }))).toEqual([`The player's journal of the chat ${CHAT} (at /quests/0) is in the data.`]);
  expect(held(await offer.call("journal_read", { at: "/open" })).value).toBe(viaPage.open);
  expect(linesOf(await offer.call("journal_read", { at: "/nothing" }))).toEqual(["The answer holds nothing at /nothing."]);
  expect(linesOf(await offer.call("journal_read", { turn: "turn-nowhere" }))[0]).toContain("There is no turn turn-nowhere in this chat.");
}, 30_000);

test("quests_list pages the chat's quests as the page does, and quest_read gives one in full by its id or its name", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const first = await offer.call("quests_list", { limit: 2 });
  expect(first?.error).toBeUndefined();
  const viaPage = (await b.page<Page>("GET", `/api/v1/chats/${CHAT}/quests?limit=2`)).body;
  expect(viaPage.items).toHaveLength(2);
  // The page hands on an opaque cursor; the tool names the last quest of the page, which is what the next page follows.
  const last = viaPage.items[1]?.id ?? "";
  expect(held(first)).toEqual({ chat: CHAT, page: { items: viaPage.items, next: last } as never });
  expect(linesOf(first)).toEqual([`2 quests of the chat ${CHAT} are in the data; name ${last} as \`after\` to read on.`]);
  const second = await offer.call("quests_list", { limit: 2, after: last });
  const secondViaPage = (await b.page<Page>("GET", `/api/v1/chats/${CHAT}/quests?limit=2&cursor=${viaPage.next}`)).body;
  expect((held(second).page as unknown as Page).items).toEqual(secondViaPage.items);
  expect(linesOf(await offer.call("quests_list", { after: "q-gone" }))[0]).toContain("The quests have no q-gone any more");

  const id = viaPage.items[0]?.id ?? "";
  const name = viaPage.items[0]?.name ?? "";
  const one = await offer.call("quest_read", { quest: id });
  expect(one?.error).toBeUndefined();
  expect(held(one)).toEqual({ chat: CHAT, quest: id, at: "", value: (await b.page("GET", `/api/v1/chats/${CHAT}/quests/${id}`)).body as never });
  expect(held(await offer.call("quest_read", { quest: name, at: "/quest/id" })).value).toBe(id);
  const nowhere = await offer.call("quest_read", { quest: "no-such-quest" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain("The chat has no quest no-such-quest.");
  expect(linesOf(await offer.call("quest_read", {}))[0]).toStartWith("Nothing was read: give quest");
}, 30_000);
