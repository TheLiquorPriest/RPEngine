// The Assistant's `cast_desk` family: a talk of a chat is offered the Cast page's tools, and each calls what the page's routes call: the cast
// and a character's record read as the page reads them, an entry struck and its strike taken back, a perception written, a casting set or
// pinned, a base redrawn, a source bound, and a person named, each the user's own change of no turn; what the cast refuses is told in the
// cast's own words. Played through the stand-in Lumiverse over a chat that plays a starter world. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { addCharacter, writeCast } from "../../src/cast/record";
import { STARTER_WORLDS } from "../../src/packs/index";
import { CHAT, CONNECTION, openTurnBed, PRESET, playsWorld, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const NAMES = ["cast_read", "cast_perceptions", "cast_reword", "cast_strike", "cast_perception_write", "cast_pin", "cast_redraw", "cast_bind", "cast_name"];

/** A bed whose chat plays a starter world, with Lumiverse's stand-in holding a card, and replies for the turns it plays. */
async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [replying("The lake goes quiet."), replying("The hours pass.")] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  b.host.db?.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  b.host.db?.run("INSERT INTO characters (id, name, user_id) VALUES (?, ?, ?)", "char-bram", "Bram", USER);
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

/** Two characters of the chat's cast, Bram and Wren, with what the Author kept of each: Wren holds two things she knows and one memory. */
async function cast(b: TurnBed): Promise<{ bram: string; wren: string; seal: string; rent: string }> {
  const made = await b.app.writes.run(async (db) => ({ bram: (await addCharacter(db, USER, CHAT, "Bram", 1)).id, wren: (await addCharacter(db, USER, CHAT, "Wren", 1)).id }));
  const writer = { user: USER, turn: null, chat: CHAT, by: "author", agent: "author-1", job: null, at: null, now: 5 };
  const rows = await b.app.writes.run(() =>
    writeCast(b.turns.store, writer, [
      { character: made.wren, part: "knowledge", item: null, value: { text: "The reeve's seal is chipped." } },
      { character: made.wren, part: "knowledge", item: null, value: { text: "Bram owes rent.", how: "Overheard in the market." } },
      { character: made.wren, part: "memory", item: null, value: { text: "Bram's hand shook as he passed me the letter.", gist: "Bram's shaking hand.", top: true } },
      { character: made.wren, part: "mind", item: null, value: { kind: "feeling", text: "Concern.", about: ["Bram"] } },
    ]),
  );
  return { ...made, seal: rows[0]?.item ?? "", rent: rows[1]?.item ?? "" };
}

/** The bed's chat plays a turn: its id. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

interface Record {
  character: { id: string; casting: { as: string; pinned: boolean; line: string | null } | null; person: string | null };
  knowledge: { items: { id: string; struck: boolean; by: string | null; fields: { text: string } }[] };
  base: { part: string; version: number; text: string; standing: boolean }[];
  sources: { kind: string; ref: string; state: string }[];
}

async function record(b: TurnBed, who: string): Promise<Record> {
  return (await b.page<Record>("GET", `/api/v1/chats/${CHAT}/cast/${who}`)).body;
}

test("a talk of a chat finds the Cast tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "cast_desk" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("cast_read", {}))[0]).toStartWith("cast_read works on a chat");
});

test("cast_read gives the cast and one character's record as the page does, at a pointer, as an outline or in pieces", async () => {
  const b = await bed();
  const { wren } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const list = await offer.call("cast_read", {});
  expect(list?.error).toBeUndefined();
  expect(held(list)).toEqual({ chat: CHAT, at: "", value: (await b.page("GET", `/api/v1/chats/${CHAT}/cast`)).body as never });
  expect(linesOf(list)).toEqual([`The cast of the chat ${CHAT} is in the data.`]);

  const one = await offer.call("cast_read", { who: "Wren" });
  expect(held(one).value).toEqual((await b.page("GET", `/api/v1/chats/${CHAT}/cast/Wren`)).body as never);
  expect(linesOf(one)).toEqual([`Wren's record in the chat ${CHAT} is in the data.`]);

  // A list of the record further back, and a part of the answer by a pointer.
  const known = await offer.call("cast_read", { who: "Wren", at: "/knowledge/items", part: "knowledge", skip: 1 });
  expect((held(known).value as { fields: { text: string } }[]).map((k) => k.fields.text)).toEqual(["The reeve's seal is chipped."]);

  // Longer than one answer holds (a base document of 7,000 characters): an outline of what the record holds, then pieces of its text.
  await offer.call("cast_redraw", { who: "Wren", background: "x".repeat(7_000) });
  const big = await offer.call("cast_read", { who: "Wren" });
  expect(big?.error).toBeUndefined();
  expect(linesOf(big)[0]).toStartWith("What is at the top is ");
  expect(Object.keys(held(big).outline as JsonObject)).toEqual(expect.arrayContaining(["character", "base", "knowledge", "memories"]));
  const piece = held(await offer.call("cast_read", { who: "Wren", offset: 0 }));
  expect(piece.offset).toBe(0);
  expect(typeof piece.next).toBe("number");
  expect((piece.text as string).length).toBe(6_000);

  const bad = await offer.call("cast_read", { who: "Wren", at: "no-slash" });
  expect(bad?.error).toBe(true);
  expect(linesOf(bad)[0]).toStartWith("The pointer no-slash cannot be read");
  const nothing = await offer.call("cast_read", { who: "Wren", at: "/nothing" });
  expect(linesOf(nothing)).toEqual(["The answer holds nothing at /nothing."]);

  // The cast's own words refuse a character it does not have.
  const unknown = await offer.call("cast_read", { who: "Zed" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)[0]).toContain("There is no Zed in the cast");
  expect(wren).not.toBe("");
});

test("the owner Assistant reads the current revision and edits one private entry through the Cast operation", async () => {
  const b = await bed();
  const { wren, bram } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(offer.family("cast_reword")).toBe("cast_desk");
  const tool = (await b.turns.env.tools.all(TALK_OF_CHAT)).find((t) => t.name === "cast_reword")!;
  for (const part of ["mind", "memories"]) {
    const read = async () => held(await offer.call("cast_read", { who: wren, at: `/${part}/items/0` })).value;
    const before = await read();
    if (!isObject(before) || typeof before.rev !== "string" || typeof before.id !== "string") throw new Error("missing current entry");
    const body = { who: wren, id: before.id, rev: before.rev, text: `A private change to ${part}.` };
    for (const agent of [{ id: "other", definition: "ensemble", plays: "ferry" }, { id: "other", definition: "character", plays: wren }, { id: "other", definition: "author" }]) {
      const denied = await tool.run(body, { scope: TALK_OF_CHAT, agent, run: "run-talk", callId: crypto.randomUUID(), signal: new AbortController().signal, onUpdate: () => undefined });
      expect(denied.error).toBeDefined();
      expect(JSON.stringify(denied)).not.toContain(body.text);
    }
    expect((await offer.call("cast_reword", { ...body, who: bram }))?.error).toBeDefined();
    const invalid = await offer.call("cast_reword", { ...body, text: " " });
    expect(invalid?.error).toBeDefined();
    expect(linesOf(invalid).join("").trim()).not.toBe("");
    expect(await read()).toEqual(before);
    const done = await offer.call("cast_reword", body);
    expect(done?.error).toBeUndefined();
    expect(linesOf(done).join("")).toContain(body.id);
    expect(held(done)).toEqual({ chat: CHAT, who: wren, id: body.id, changed: true });
    expect(JSON.stringify(done)).not.toContain(body.text);
    expect(receiptOf(done)).toMatchObject({ changed: [`chat:${CHAT}:cast:${wren}`] });
    const now = await read();
    if (!isObject(now) || typeof now.rev !== "string") throw new Error("missing revision");
    expect(now.rev).not.toBe(body.rev);
    expect(now.fields).toMatchObject({ text: body.text });
    const stale = await offer.call("cast_reword", body);
    expect(stale?.error).toBeDefined();
    expect(linesOf(stale).join("")).toContain(body.id);
    const unchanged = await offer.call("cast_reword", { ...body, rev: now.rev });
    expect(held(unchanged).changed).toBe(false);
    expect(linesOf(unchanged).join("")).toContain(body.id);
    expect(receiptOf(unchanged)).toBeUndefined();
  }
});

test("cast_strike strikes an entry as the user's own change, takes the strike back, and refuses what the record does not hold", async () => {
  const b = await bed();
  const { wren, rent } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const struck = await offer.call("cast_strike", { who: "Wren", id: rent, why: "She misheard." });
  expect(struck?.error).toBeUndefined();
  expect(linesOf(struck)[0]).toStartWith(`The entry ${rent} on Wren's record is struck`);
  expect(receiptOf(struck)).toEqual({ changed: [`chat:${CHAT}:cast`], changes: [] });
  const after = (await record(b, wren)).knowledge.items.find((k) => k.id === rent);
  expect(after).toMatchObject({ struck: true });

  // Said again, it is struck already.
  expect(linesOf(await offer.call("cast_strike", { who: "Wren", id: rent }))[0]).toBe(`The entry ${rent} on Wren's record was in that state already, so nothing was changed.`);

  const back = await offer.call("cast_strike", { who: "Wren", id: rent, struck: false });
  expect(linesOf(back)[0]).toStartWith(`The strike of the entry ${rent} on Wren's record is taken back`);
  expect((await record(b, wren)).knowledge.items.find((k) => k.id === rent)).toMatchObject({ struck: false });

  const nowhere = await offer.call("cast_strike", { who: "Wren", id: "k-nowhere" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toContain("Wren has no entry k-nowhere on this chat's record.");
  expect(linesOf(await offer.call("cast_strike", { who: "Wren" }))[0]).toStartWith("Nothing was changed: give who");
});

test("cast_pin sets and pins a casting and takes the pin away, as the page does", async () => {
  const b = await bed();
  const { bram } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const pinned = await offer.call("cast_pin", { who: "Bram", as: "principal", pin: true });
  expect(pinned?.error).toBeUndefined();
  expect(linesOf(pinned)[0]).toStartWith("Bram's casting is pinned");
  expect(receiptOf(pinned)).toEqual({ changed: [`chat:${CHAT}:cast:${bram}`], changes: [] });
  expect((await record(b, bram)).character.casting).toEqual({ as: "principal", pinned: true, line: null });

  const set = await offer.call("cast_pin", { who: "Bram", as: "extra", line: "Wipes the bar." });
  expect(linesOf(set)[0]).toStartWith("Bram's casting is set");
  expect((await record(b, bram)).character.casting).toEqual({ as: "extra", pinned: false, line: "Wipes the bar." });
  expect(linesOf(await offer.call("cast_pin", { who: "Bram", as: "extra", line: "Wipes the bar." }))[0]).toStartWith("Bram's record was in that state already");

  expect(linesOf(await offer.call("cast_pin", { who: "Bram", unpin: true }))[0]).toBe("Bram's record was in that state already, so nothing was changed. The data gives the cast's own notes.");
  expect(linesOf(await offer.call("cast_pin", { who: "Bram" }))[0]).toStartWith("Nothing was changed: give `as`");
  expect(linesOf(await offer.call("cast_pin", { who: "Bram", as: "extra", unpin: true }))[0]).toStartWith("Nothing was changed: give how large a part");
});

test("cast_redraw writes the next version of each base document that differs, and says nothing was sent when none is given", async () => {
  const b = await bed();
  const { bram } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const drawn = await offer.call("cast_redraw", { who: "Bram", soul: "Keeps the lamp lit through the night." });
  expect(drawn?.error).toBeUndefined();
  expect(linesOf(drawn)[0]).toStartWith("Bram's base is redrawn");
  expect(receiptOf(drawn)).toEqual({ changed: [`chat:${CHAT}:cast:${bram}`], changes: [] });
  expect((await record(b, bram)).base).toMatchObject([{ part: "soul", version: 1, text: "Keeps the lamp lit through the night.", standing: true }]);

  // The same text again writes nothing; a new one is the next version, the first kept.
  expect(linesOf(await offer.call("cast_redraw", { who: "Bram", soul: "Keeps the lamp lit through the night." }))[0]).toStartWith("Bram's record was in that state already");
  await offer.call("cast_redraw", { who: "Bram", soul: "Lets the lamp go out." });
  expect((await record(b, bram)).base.map((v) => [v.part, v.version, v.standing])).toEqual([["soul", 1, false], ["soul", 2, true]]);

  const nothing = await offer.call("cast_redraw", { who: "Bram" });
  expect(held(nothing).notes).toEqual(["Nothing was sent to change in Bram's record."]);
});

test("cast_bind binds a source Lumiverse holds, says it again, takes it away, and refuses one it does not hold", async () => {
  const b = await bed();
  const { bram } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const absent = await offer.call("cast_bind", { who: "Bram", kind: "card", ref: "char-nowhere" });
  expect(absent?.error).toBe(true);
  expect(linesOf(absent)[0]).toContain("Lumiverse holds no card char-nowhere");

  const bound = await offer.call("cast_bind", { who: "Bram", kind: "card", ref: "char-bram", defines: "outer" });
  expect(bound?.error).toBeUndefined();
  expect(linesOf(bound)[0]).toBe("The source is bound to Bram as the user's own change.");
  expect((await record(b, bram)).sources).toMatchObject([{ kind: "card", ref: "char-bram" }]);

  const gone = await offer.call("cast_bind", { who: "Bram", kind: "card", ref: "char-bram", drop: true });
  expect(linesOf(gone)[0]).toBe("The source is taken away from Bram.");
  expect((await record(b, bram)).sources).toEqual([]);
  expect(linesOf(await offer.call("cast_bind", { who: "Bram", kind: "card" }))[0]).toStartWith("Nothing was changed: give kind");
});

test("cast_name ties a character to a person of the world, refuses a name the world does not have, and takes the reference away", async () => {
  const b = await bed();
  const { bram } = await cast(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const doc = STARTER_WORLDS.modern_slice_of_life!("modern_slice_of_life", "modern_slice_of_life");
  const person = Object.values(doc.entities).find((e) => e.kind === "character" && e.id !== "pov");
  if (person === undefined) throw new Error("the starter world has no character");

  const lost = await offer.call("cast_name", { who: "Bram", person: "Nobody Atall" });
  expect(lost?.error).toBe(true);
  expect(linesOf(lost)[0]).toContain("no one in the world is named Nobody Atall");

  const named = await offer.call("cast_name", { who: "Bram", person: person.name });
  expect(named?.error).toBeUndefined();
  expect(linesOf(named)[0]).toBe("Bram is tied to the person of the world, as the user's own change.");
  expect((await record(b, bram)).character.person).toBe(person.id);

  expect(linesOf(await offer.call("cast_name", { who: "Bram", clear: true }))[0]).toBe("Bram is no longer tied to a person of the world.");
  expect((await record(b, bram)).character.person).toBeNull();
  expect(linesOf(await offer.call("cast_name", { who: "Bram" }))[0]).toStartWith("Nothing was changed: give the person");
});

test("cast_perception_write writes a perception of a played turn, corrects it and strikes it, and cast_perceptions reads the record", async () => {
  const b = await bed();
  const { wren } = await cast(b);
  const turn = await play(b, "I wave to Wren.");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const bad = await offer.call("cast_perception_write", { who: wren, turn, id: " ", reach: "part", content: "An edit without a target." });
  expect(bad?.error).toBe(true);
  const missing = await offer.call("cast_pin", { who: "c-999999", as: "extra", pin: true });
  expect(missing?.error).toBe(true);
  expect(linesOf(missing)[0]).toContain("There is no c-999999 in the cast");

  const written = await offer.call("cast_perception_write", { who: "Wren", turn, reach: "part", content: "The seal glints behind the bar.", knows: ["The seal is chipped."] });
  expect(written?.error).toBeUndefined();
  const id = (held(written).perception as { id: string }).id;
  expect(linesOf(written)[0]).toStartWith(`The perception ${id} of Wren is written`);
  expect(receiptOf(written)).toEqual({ changed: [`chat:${CHAT}:cast:Wren`], changes: [] });
  const perceived = (await b.page<{ perceptions: { items: { id: string; struck: boolean }[] } }>("GET", `/api/v1/chats/${CHAT}/cast/${wren}`)).body.perceptions.items;
  expect(perceived).toMatchObject([{ id, struck: false }]);

  const record = await offer.call("cast_perceptions", { turn, count: 1 });
  expect(held(record).record).toEqual((await b.page("GET", `/api/v1/chats/${CHAT}/perceptions?turn=${turn}&count=1`)).body as never);
  expect(linesOf(record)).toEqual(["The perception record of 1 turn is in the data."]);

  await offer.call("cast_perception_write", { who: "Wren", id, knows: [] });
  const struck = await offer.call("cast_perception_write", { who: "Wren", id, drop: true, why: "It was a different lamp." });
  expect(struck?.error).toBeUndefined();
  expect((await b.page<{ perceptions: { items: { id: string; struck: boolean }[] } }>("GET", `/api/v1/chats/${CHAT}/cast/${wren}`)).body.perceptions.items).toMatchObject([{ id, struck: true }]);

  const nowhere = await offer.call("cast_perception_write", { who: "Wren", id: "p-nowhere", content: "x" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)[0]).toStartWith("RPE did not do it, and nothing was changed:");
  expect(linesOf(await offer.call("cast_perception_write", {}))[0]).toStartWith("Nothing was changed: give who");
}, 30_000);
