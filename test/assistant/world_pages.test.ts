// The Assistant's `world_pages` family: each tool is called once through a talk of a chat, as RPH calls a host tool, and answers true: the history of
// a value, what changed between two turns, what no longer applies, a level's systems, the chat's things as the player and the GM read them, and Tidy up.
// Played through the stand-in Lumiverse over a chat that plays a starter world. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { CHAT, CONNECTION, openTurnBed, PRESET, playsWorld, replying, settledTurn, type TurnBed } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

test("every tool of the world_pages family answers true when it is called once through a talk of a chat", async () => {
  const b = await openTurnBed({ answers: [replying("The lake goes quiet.")] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  b.host.send(CHAT, "I look at the lake.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const turn = (await settledTurn(b, out.generationId!)).id;
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const calls: [string, JsonObject][] = [
    ["value_history", { ref: "entity:pov", part: "place", limit: 5 }],
    ["chat_between", { from: turn }],
    ["not_applied_read", {}],
    ["level_systems", { ref: "world" }],
    ["things_browse", {}],
    ["thing_page", { thing: "pov_phone", offset: 0 }],
    ["things_catalog", { at: "/pick" }],
    ["gm_things_list", { at: "/here" }],
    ["gm_thing_page", { thing: "pov_phone" }],
    ["tidy_read", {}],
    ["tidy_leave", { key: "a-finding-that-is-not-there" }],
  ];
  for (const [name, args] of calls) {
    expect({ name, family: offer.family(name) }).toEqual({ name, family: "world_pages" });
    const answer = await offer.call(name, args);
    expect({ name, error: answer?.error, lines: linesOf(answer).length > 0 }).toEqual({ name, error: undefined, lines: true });
    expect(isObject(held(answer))).toBe(true);
  }

  // `books_check` starts a Clerk `for: "books"` job tied to no turn (4.74) and matches the World page route `POST /api/v1/chats/:chat/world/check-books`.
  expect(offer.family("books_check")).toBe("world_pages");
  const books = await offer.call("books_check", { all: true });
  expect(books?.error).toBeUndefined();
  const booksData = held(books);
  expect(isObject(booksData.job)).toBe(true);
  const job = booksData.job as JsonObject;
  expect(typeof job.id).toBe("string");
  expect((job.scope as JsonObject).turn).toBeUndefined();
}, 30_000);
