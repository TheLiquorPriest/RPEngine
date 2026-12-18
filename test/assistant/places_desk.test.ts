// The Assistant's `places_desk` family: a talk of a chat is offered the Places page's tools, and each calls what the page's routes call: the
// chat's places a page at a time, one place in full by its id or its name, and the owner's own words written as a place's base, the player's own
// change; what the story refuses is told in the story's own words. Played through the stand-in Lumiverse over a chat that plays a starter world.
// Every name is invented.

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

const NAMES = ["places_list", "place_read", "place_base_write"];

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

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

interface Page {
  items: { place: string; name: string }[];
  next: string | null;
}

interface Place {
  place: string;
  name: string;
  base: { text: string | null; world: boolean; by: string | null };
}

test("a talk of a chat finds the three Places tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "places_desk" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("places_list", {}))[0]).toStartWith("places_list works on a chat");
});

test("places_list pages the chat's places as the page does, and the page after a place that is gone is told in the story's words", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const first = await offer.call("places_list", { limit: 3 });
  expect(first?.error).toBeUndefined();
  const viaPage = (await b.page<Page>("GET", `/api/v1/chats/${CHAT}/places?limit=3`)).body;
  expect(viaPage.items).toHaveLength(3);
  // The page hands on an opaque cursor; the tool names the last place of the page, which is what the next page follows.
  const last = viaPage.items[2]?.place ?? "";
  expect(held(first)).toEqual({ chat: CHAT, page: { items: viaPage.items, next: last } as never });
  expect(linesOf(first)).toEqual([`3 places of the chat ${CHAT} are in the data; name ${last} as \`after\` to read on.`]);

  const second = await offer.call("places_list", { limit: 3, after: last });
  const secondViaPage = (await b.page<Page>("GET", `/api/v1/chats/${CHAT}/places?limit=3&cursor=${viaPage.next}`)).body;
  expect((held(second).page as unknown as Page).items).toEqual(secondViaPage.items);

  const gone = await offer.call("places_list", { after: "p-gone" });
  expect(gone?.error).toBe(true);
  expect(linesOf(gone)[0]).toContain("The places have no p-gone any more");
}, 30_000);

test("place_read gives one place in full as the page does, by its id or its name, at a pointer, and refuses a place the chat does not have", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const record = (await b.page<Place>("GET", `/api/v1/chats/${CHAT}/places/rusty_anchor`)).body;

  const byId = await offer.call("place_read", { place: "rusty_anchor" });
  expect(byId?.error).toBeUndefined();
  expect(held(byId)).toEqual({ chat: CHAT, place: "rusty_anchor", at: "", value: record as never });
  expect(linesOf(byId)).toEqual([`rusty_anchor's record in the chat ${CHAT} is in the data.`]);

  const byName = await offer.call("place_read", { place: "The Rusty Anchor", at: "/name" });
  expect(held(byName).value).toBe(record.name);

  const piece = held(await offer.call("place_read", { place: "rusty_anchor", offset: 0 }));
  expect(piece.offset).toBe(0);

  const nowhere = await offer.call("place_read", { place: "no-such-place" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain("The chat has no place no-such-place.");
  expect(linesOf(await offer.call("place_read", {}))[0]).toStartWith("Nothing was changed: give place");
}, 30_000);

test("place_base_write writes the user's own words as a place's base, and refuses a place the chat does not have", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect((await b.page<Place>("GET", `/api/v1/chats/${CHAT}/places/rusty_anchor`)).body.base.world).toBe(true);

  const written = await offer.call("place_base_write", { place: "rusty_anchor", text: "  A low tavern that smells of tar and fried onions.  " });
  expect(written?.error).toBeUndefined();
  expect(linesOf(written)).toEqual(["The base of rusty_anchor is written as the user's own change; the Author is told at its next start. The data gives the change and the base as it now reads."]);
  expect(receiptOf(written)).toEqual({ changed: [`chat:${CHAT}:place:rusty_anchor`], changes: [] });
  const after = (await b.page<Place>("GET", `/api/v1/chats/${CHAT}/places/rusty_anchor`)).body.base;
  expect(after).toMatchObject({ text: "A low tavern that smells of tar and fried onions.", world: false, by: "player" });
  expect(((held(written).written as JsonObject).base as JsonObject).text).toBe("A low tavern that smells of tar and fried onions.");

  const nowhere = await offer.call("place_base_write", { place: "no-such-place", text: "x" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain("The chat has no place no-such-place.");
  expect(linesOf(await offer.call("place_base_write", { place: "rusty_anchor" }))[0]).toStartWith("Nothing was changed: give text");
  expect(linesOf(await offer.call("place_base_write", { text: "x" }))[0]).toStartWith("Nothing was changed: give place");
}, 30_000);
