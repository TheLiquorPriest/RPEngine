// The Assistant's `story_desk` family: a talk of a chat is offered the Story page's tools, and each calls what the page's routes call: the
// story record, its timeline, its coverage, the story so far, an item corrected or struck (and its strike taken back) as the user's own change
// of no turn, how RPE's hide of old messages stands, Unhide all, and the history window's marker; what the story refuses is told in the story's
// own words. Played through the stand-in Lumiverse over a chat that plays a starter world. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { writeStory } from "../../src/story/record";
import { CHAT, CONNECTION, openTurnBed, PRESET, playsWorld, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const NAMES = ["story_read", "story_timeline", "story_coverage", "story_so_far", "story_correct", "story_strike", "story_hidden", "story_unhide", "chat_window"];

/** A bed whose chat plays a starter world, with replies for the turns it plays. */
async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [replying("The lake goes quiet."), replying("The hours pass.")] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  b.host.db?.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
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

/** The bed's chat plays a turn: its id. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

/** What the Author kept of the story on a played turn: a thread and a beat, by id. */
async function story(b: TurnBed): Promise<{ turn: string; thread: string; beat: string }> {
  const turn = await play(b, "I ask who sealed the letter.");
  const writer = { user: USER, chat: CHAT, turn, by: "author", agent: "author-1", job: null, source: null };
  const written = await b.app.writes.run(() =>
    writeStory(b.turns.store, writer, [
      { part: "thread", item: null, value: { text: "Who sealed the letter?", kind: "question", hot: true } },
      { part: "beat", item: null, value: { text: "The letter is passed across the bar." } },
    ]),
  );
  return { turn, thread: written[0]?.item ?? "", beat: written[1]?.item ?? "" };
}

interface Record {
  model: { thread: { items: { id: string; struck: boolean; by: string | null; fields: { text: string } }[] } };
}

async function record(b: TurnBed): Promise<Record> {
  return (await b.page<Record>("GET", `/api/v1/chats/${CHAT}/story`)).body;
}

test("a talk of a chat finds the nine Story tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "story_desk" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("story_read", {}))[0]).toStartWith("story_read works on a chat");
});

test("story_read gives the record as the page does, further back by part and skip, at a pointer, as an outline or in pieces", async () => {
  const b = await bed();
  const { turn, thread } = await story(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const whole = await offer.call("story_read", {});
  expect(whole?.error).toBeUndefined();
  expect(held(whole)).toEqual({ chat: CHAT, at: "", value: (await b.page("GET", `/api/v1/chats/${CHAT}/story`)).body as never });
  expect(linesOf(whole)).toEqual([`The story of the chat ${CHAT} is in the data.`]);

  const threads = await offer.call("story_read", { part: "thread", at: "/model/thread/items" });
  expect((held(threads).value as { id: string }[]).map((t) => t.id)).toEqual([thread]);
  const none = await offer.call("story_read", { part: "thread", skip: 1, at: "/model/thread/items" });
  expect(held(none).value).toEqual([]);

  // As the record stood at a turn.
  const then = await offer.call("story_read", { turn, at: "/turn" });
  expect(held(then)).toEqual({ chat: CHAT, turn, at: "/turn", value: turn });

  const piece = held(await offer.call("story_read", { offset: 0 }));
  expect(piece.offset).toBe(0);
  expect(typeof piece.size).toBe("number");

  const bad = await offer.call("story_read", { at: "no-slash" });
  expect(bad?.error).toBe(true);
  expect(linesOf(bad)[0]).toStartWith("The pointer no-slash cannot be read");
  expect(linesOf(await offer.call("story_read", { at: "/nothing" }))).toEqual(["The answer holds nothing at /nothing."]);

  const gone = await offer.call("story_read", { turn: "turn-nowhere" });
  expect(gone?.error).toBe(true);
  expect(linesOf(gone)[0]).toContain("There is no turn turn-nowhere in this chat.");
}, 30_000);

test("story_timeline pages the chapters, scenes and beats as the page does, and story_coverage and story_so_far give what the page gives", async () => {
  const b = await bed();
  const { beat } = await story(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const page = await offer.call("story_timeline", {});
  expect(page?.error).toBeUndefined();
  expect(held(page).page).toEqual((await b.page("GET", `/api/v1/chats/${CHAT}/story/timeline`)).body as never);
  expect(linesOf(page)).toEqual(["1 row of the timeline is in the data, and it ends there."]);
  expect(JSON.stringify(held(page).page)).toContain(beat);
  expect(linesOf(await offer.call("story_timeline", { after: "i-nowhere" }))[0]).toStartWith("RPE did not do it, and nothing was changed:");

  const coverage = await offer.call("story_coverage", {});
  expect(held(coverage)).toEqual({ chat: CHAT, at: "", value: (await b.page("GET", `/api/v1/chats/${CHAT}/story/coverage`)).body as never });

  const soFar = await offer.call("story_so_far", {});
  const viaPage = await b.page("GET", `/api/v1/chats/${CHAT}/story/so-far`);
  expect(viaPage.status).toBe(200);
  expect(held(soFar).value).toEqual(viaPage.body as never);
}, 30_000);

test("story_strike strikes an item as the user's own change, takes the strike back, and refuses what the record does not hold", async () => {
  const b = await bed();
  const { thread } = await story(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const struck = await offer.call("story_strike", { id: thread, why: "It was a different letter." });
  expect(struck?.error).toBeUndefined();
  expect(linesOf(struck)[0]).toStartWith(`The item ${thread} is struck`);
  expect(receiptOf(struck)).toEqual({ changed: [`chat:${CHAT}:story:${thread}`], changes: [] });
  expect((await record(b)).model.thread.items).toMatchObject([{ id: thread, struck: true }]);

  expect(linesOf(await offer.call("story_strike", { id: thread }))[0]).toBe(`The item ${thread} was in that state already, so nothing was changed.`);
  expect(linesOf(await offer.call("story_strike", { id: thread, struck: false }))[0]).toStartWith(`The strike of the item ${thread} is taken back`);
  expect((await record(b)).model.thread.items).toMatchObject([{ id: thread, struck: false }]);

  const nowhere = await offer.call("story_strike", { id: "t-nowhere" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain('holds no "t-nowhere"');
  expect(linesOf(await offer.call("story_strike", {}))[0]).toStartWith("Nothing was changed: give id");
}, 30_000);

test("story_correct sets the fields of an item as the user's own change and says what of them could not be read", async () => {
  const b = await bed();
  const { thread } = await story(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const done = await offer.call("story_correct", { id: thread, fields: { text: "Who stamped the letter?" } });
  expect(done?.error).toBeUndefined();
  expect(linesOf(done)[0]).toStartWith(`The item ${thread} is corrected as the user's own change`);
  expect(receiptOf(done)).toEqual({ changed: [`chat:${CHAT}:story:${thread}`], changes: [] });
  expect((held(done).correction as { changed: boolean }).changed).toBe(true);
  const after = (await record(b)).model.thread.items[0];
  expect(after).toMatchObject({ id: thread, fields: { text: "Who stamped the letter?" } });
  // The user's own change is the player's, of no turn: the page shows it as his.
  expect((await b.page<{ model: { thread: { items: { writes: { by: string }[] }[] } } }>("GET", `/api/v1/chats/${CHAT}/story`)).body.model.thread.items[0]?.writes.at(-1)?.by).toBe("player");

  const nowhere = await offer.call("story_correct", { id: "t-nowhere", fields: { text: "x" } });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain('holds no "t-nowhere"');
  expect(linesOf(await offer.call("story_correct", { id: thread }))[0]).toStartWith("Nothing was changed: give fields");
  expect(linesOf(await offer.call("story_correct", { fields: { text: "x" } }))[0]).toStartWith("Nothing was changed: give id");
}, 30_000);

test("story_hidden says how RPE's hide stands, story_unhide shows again what it hid, and chat_window reads the marker as the page does", async () => {
  const b = await bed();
  await play(b, "I wave.");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const hidden = await offer.call("story_hidden", {});
  expect(hidden?.error).toBeUndefined();
  expect(held(hidden).hide).toEqual((await b.page("GET", `/api/v1/chats/${CHAT}/history/hidden`)).body as never);
  expect(linesOf(hidden)[0]).toStartWith(`RPE holds no message of the chat ${CHAT} as hidden in Lumiverse`);

  const unhide = await offer.call("story_unhide", {});
  expect(unhide?.error).toBeUndefined();
  expect(linesOf(unhide)).toEqual([`RPE held no message of the chat ${CHAT} as hidden, so none was shown.`]);
  expect(receiptOf(unhide)).toEqual({ changed: [], changes: [] });

  const window = await offer.call("chat_window", {});
  expect(window?.error).toBeUndefined();
  expect(held(window).window).toEqual((await b.page("GET", `/api/v1/chats/${CHAT}/window`)).body as never);
  expect(linesOf(window)[0]).toStartWith(`The history window of the chat ${CHAT} is `);
}, 30_000);
