// The Assistant's `chat_requests` family: a talk of a chat is offered the tools that hold what the player asks for beside his words, and each calls
// what the chat's request routes call: what waits listed, a composer control's ask held for the next message in place of one of its kind, one
// that waits withdrawn, a press a turn did not carry out held again or dropped; what the routes refuse is told in the request answers' words.
// Played through the stand-in Lumiverse over a chat that plays a starter world. Every name is invented.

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

const NAMES = ["requests_list", "request_hold", "request_withdraw", "request_again", "request_drop"];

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

interface Waiting {
  requests: { id: string; kind: string; asked: { choice?: string; words?: string | null } }[];
}

async function waiting(b: TurnBed): Promise<Waiting["requests"]> {
  return (await b.page<Waiting>("GET", `/api/v1/chats/${CHAT}/requests`)).body.requests;
}

test("a talk of a chat finds the five request tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "chat_requests" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("requests_list", {}))[0]).toStartWith("requests_list works on a chat");
});

test("request_hold holds a composer control's ask for the next message in place of one of its kind, requests_list says what waits, and request_withdraw takes one back", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(linesOf(await offer.call("requests_list", {}))).toEqual([`Nothing waits in the chat ${CHAT} for the next message.`]);

  const first = await offer.call("request_hold", { kind: "depth", choice: "thorough", words: "  Take your time.  " });
  expect(first?.error).toBeUndefined();
  expect(linesOf(first)).toEqual(["The depth ask is held for the next message, in place of one of its kind that waited."]);
  expect(receiptOf(first)).toEqual({ changed: [`chat:${CHAT}:requests`], changes: [] });
  const id = (held(first).request as { id: string }).id;
  expect(await waiting(b)).toMatchObject([{ id, kind: "depth", asked: { choice: "thorough", words: "Take your time." } }]);

  // Another of its kind takes its place.
  const second = await offer.call("request_hold", { kind: "depth", choice: "quick" });
  const next = (held(second).request as { id: string }).id;
  expect((await waiting(b)).map((r) => [r.id, r.kind])).toEqual([[next, "depth"]]);

  const listed = await offer.call("requests_list", {});
  expect(linesOf(listed)).toEqual([`1 request waits in the chat ${CHAT} for the next message; the data gives each.`]);
  expect(held(listed).requests).toEqual((await waiting(b)) as never);

  const withdrawn = await offer.call("request_withdraw", { request: next });
  expect(linesOf(withdrawn)).toEqual([`The request ${next} is withdrawn.`]);
  expect(receiptOf(withdrawn)).toEqual({ changed: [`chat:${CHAT}:requests`], changes: [] });
  expect(await waiting(b)).toEqual([]);

  const gone = await offer.call("request_withdraw", { request: next });
  expect(gone?.error).toBe(true);
  expect(linesOf(gone)[0]).toBe(`RPE did not do it, and nothing was changed: No request ${next} waits in this chat.`);
  expect(linesOf(await offer.call("request_withdraw", {}))).toEqual(["Nothing was changed: give request, the request's id."]);
  expect(linesOf(await offer.call("request_hold", { kind: "depth" }))).toEqual(["Nothing was held: give kind (depth or swipe) and choice, the choice the control offers."]);
}, 30_000);

test("request_hold keeps no ask longer than the setting allows, and request_again and request_drop refuse a press no turn was told, in the request answers' words", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const long = await offer.call("request_hold", { kind: "swipe", choice: "another", words: "x".repeat(200_000) });
  expect(long?.error).toBe(true);
  expect(linesOf(long)[0]).toContain("past the");
  expect(await waiting(b)).toEqual([]);

  const again = await offer.call("request_again", { request: "r-nowhere" });
  expect(again?.error).toBe(true);
  expect(linesOf(again)[0]).toBe("RPE did not do it, and nothing was changed: No press r-nowhere of this chat was told to a turn and is still shown as not carried out.");
  const drop = await offer.call("request_drop", { request: "r-nowhere" });
  expect(drop?.error).toBe(true);
  expect(linesOf(drop)[0]).toContain("No press r-nowhere of this chat was told to a turn");
  expect(linesOf(await offer.call("request_again", {}))).toEqual(["Nothing was changed: give request, the request's id."]);
  expect(linesOf(await offer.call("request_drop", {}))).toEqual(["Nothing was changed: give request, the request's id."]);
}, 30_000);
