// The Assistant's `player` family: a talk of a chat is offered the play tools, and each calls what the Play pages' routes call: the chat's
// state view read at a pointer, the chips and an answer to one, a ✎ correction and its Undo, an action of the palette recorded at once or
// played as the next turn, a timelapse, and how the map shows. What plays a turn puts the page's own line in the chat as the user's message
// and leaves the reply to the Author; what the page refuses is told in its words. Played through the stand-in Lumiverse on the scripted
// model, over a chat that plays a starter world. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { CHAT, openTurnBed, PRESET, playsWorld, replying, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A bed whose chat plays a starter world, with replies for the turns a tool plays. */
async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [replying("The lake goes quiet."), replying("The hours pass."), replying("Nothing more.")] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  // The user's chosen preset in Lumiverse, which a reply started from a tap is generated with.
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

interface View {
  hud: { weather: string; place: { id: string }; fixes: { weather: { options: { value: string; label: string }[] }; place: { entity: string; field: string } } };
  chips: { id: string }[];
  palette: { entries: { action: string }[]; timelapse: { action: string; blocked: string | null } };
}

async function view(b: TurnBed): Promise<View> {
  return (await b.page<View>("GET", `/api/v1/chats/${CHAT}/state`)).body;
}

/** The chat's messages Lumiverse holds, newest last. */
function said(b: TurnBed): { id: string; role: string; content: string }[] {
  return b.host.chats.get(CHAT)?.messages ?? [];
}

test("a talk of a chat finds the seven play tools, and a talk of no chat is told they work on a chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of ["play_state", "play_chips", "play_chip_answer", "play_fix", "play_action", "play_timelapse", "play_map_display"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "player" });
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("play_state", {}))[0]).toStartWith("play_state works on a chat");
  expect(linesOf(await none.call("play_action", { action: "pay", chat: "no-such-chat" }))[0]).not.toStartWith("play_action works on a chat");
});

test("play_state reads the state view as the page is sent it, at a pointer, as an outline or in pieces", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const now = await view(b);

  const place = await offer.call("play_state", { at: "/hud/place" });
  expect(place?.error).toBeUndefined();
  expect(held(place)).toEqual({ chat: CHAT, at: "/hud/place", value: now.hud.place as never });
  expect(linesOf(place)).toEqual([`The chat ${CHAT}'s state at /hud/place is in the data.`]);

  // The whole state is more than one answer holds: an outline of what it holds, to read further into.
  const whole = await offer.call("play_state", {});
  expect(whole?.error).toBeUndefined();
  expect(linesOf(whole)[0]).toStartWith("The state at  is ");
  const outline = held(whole).outline;
  expect(isObject(outline) && Object.keys(outline)).toEqual(expect.arrayContaining(["hud", "scene", "chips", "palette", "controls", "panels"]));
  const entry = await offer.call("play_state", { at: "/palette/entries/0" });
  expect(held(entry).value).toEqual(now.palette.entries[0] as never);

  // A piece of its JSON text, from where the call names.
  const piece = held(await offer.call("play_state", { at: "/palette", offset: 0 }));
  expect(piece.offset).toBe(0);
  expect(piece.next).toBe(String(piece.text).length);
  expect(String(piece.text).startsWith('{"')).toBe(true);

  expect(linesOf(await offer.call("play_state", { at: "/nothing/here" }))).toEqual(["The state holds nothing at /nothing/here."]);
  expect((await offer.call("play_state", { at: "hud" }))?.error).toBe(true);
  expect(linesOf(await offer.call("play_state", { turn: "no-such-turn" }))).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no turn no-such-turn.`]);
}, 30_000);

test("play_chips lists the questions waiting on the user's word, and play_chip_answer answers one go or no, and refuses what is no choice of a chip", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(linesOf(await offer.call("play_chips"))).toEqual(["No chip is under the replies, and the Keep report has no line."]);

  const scope = { user: USER, chat: CHAT, session: "a-session" };
  const ask = { agent: { id: "author-1", definition: "author" }, tool: "world_apply", lane: "engine", args: {}, at: 1000 };
  const delivered = new Map<string, { go: boolean; reason?: string }>();
  b.turns.approvals.bind({
    answer: async (_user, id, answer) => {
      if (delivered.has(id)) return { answered: false, why: "settled" };
      if (!(await b.turns.approvals.waitingIn(USER, CHAT)).some((q) => q.id === id)) return { answered: false, why: "unknown" };
      delivered.set(id, answer);
      return { answered: true };
    },
  });
  await b.turns.approvals.asked(scope, { ...ask, id: "rph-chip-1", callId: "call-1" });
  await b.turns.approvals.asked(scope, { ...ask, id: "rph-chip-2", callId: "call-2" });
  await b.until("both questions to wait", async () => ((await b.turns.approvals.waitingIn(USER, CHAT)).length === 2 ? true : null));

  const listed = await offer.call("play_chips");
  expect(linesOf(listed)).toEqual(["2 chips, 2 waiting for an answer; the data gives each with its choices."]);
  const chips = (await view(b)).chips;
  expect(held(listed).chips).toEqual(chips as never);
  const [first, second] = chips.map((c) => c.id);
  expect(first).toBe("approval:rph-chip-1");

  const go = await offer.call("play_chip_answer", { chip: first, choice: "go" });
  expect(go?.error, linesOf(go).join(" ")).toBeUndefined();
  expect(linesOf(go)).toEqual([`The user's go-ahead reaches the question ${first}; the write goes ahead.`]);
  expect(receiptOf(go)).toEqual({ changed: [`chat:${CHAT}:chip:${first}`], changes: [] });
  expect(delivered.get("rph-chip-1")).toEqual({ go: true });
  const refused = await offer.call("play_chip_answer", { chip: second, choice: "no", reason: "Not that one." });
  expect(refused?.error).toBeUndefined();
  expect(delivered.get("rph-chip-2")).toEqual({ go: false, reason: "Not that one." });

  expect(linesOf(await offer.call("play_chip_answer", { chip: first, choice: "go" }))[0]).toContain("was answered already");
  expect(linesOf(await offer.call("play_chip_answer", { chip: "approval:ap-none", choice: "go" }))[0]).toContain("waits, so nothing was done");
  expect(linesOf(await offer.call("play_chip_answer", { chip: first, choice: "maybe" }))[0]).toContain("has no choice maybe");
  expect(linesOf(await offer.call("play_chip_answer", { chip: "no-such-edit", choice: "undo" }))[0]).toStartWith("The change no-such-edit was not taken back: ");
}, 30_000);

test("play_fix corrects a field or the clock as the user's own edit with an Undo, play_chip_answer takes it back, and what the page refuses is told in its words", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const before = await view(b);
  const other = before.hud.fixes.weather.options.find((o) => o.label !== before.hud.weather);
  if (other === undefined) throw new Error("the HUD offers no other weather");

  const fixed = await offer.call("play_fix", { fix: "weather", value: other.value });
  expect(fixed?.error).toBeUndefined();
  const undo = String(held(fixed).undo);
  expect(undo).not.toBe("null");
  expect(linesOf(fixed)).toEqual([`The correction is made as the user's own edit; play_chip_answer takes it back with the id ${undo}. No message was written and no reply started.`]);
  expect(receiptOf(fixed)).toEqual({ changed: [`chat:${CHAT}:state`], changes: [] });
  expect((await view(b)).hud.weather).toBe(other.label);
  // No message was written and no turn started by a correction.
  expect(said(b).map((m) => m.role)).toEqual(["assistant"]);

  const back = await offer.call("play_chip_answer", { chip: undo, choice: "undo" });
  expect(back?.error).toBeUndefined();
  expect(linesOf(back)).toEqual([`The change ${undo} is taken back.`]);
  expect((await view(b)).hud.weather).toBe(before.hud.weather);

  // By the entity and the field the HUD's fix names, with the same effect; and the time.
  const named = before.hud.fixes.place;
  const there = await offer.call("play_fix", { entity: named.entity, field: named.field, value: before.hud.place.id });
  expect(there?.error).toBeUndefined();
  const clock = await offer.call("play_fix", { time: "2026-09-14 07:30" });
  expect(clock?.error).toBeUndefined();

  // What is not one correction, or names no field, is said so; a fix the HUD has none of is told.
  expect(linesOf(await offer.call("play_fix", { fix: "weather" }))).toEqual(["Nothing was changed: give value, what the field should hold."]);
  expect(linesOf(await offer.call("play_fix", { fix: "weather", time: "2026-09-14 07:30" }))[0]).toStartWith("Nothing was changed: give one fix at a time");
  expect(linesOf(await offer.call("play_fix", { fix: "mood", value: "calm" }))[0]).toBe("There is no HUD fix mood: they are place, weather, cash and scene; for any other field give an entity and a field. Nothing was changed.");
  expect(linesOf(await offer.call("play_fix", { value: 1 }))).toEqual(["Nothing was changed: give the entity and the field to fix."]);
  const locked = await offer.call("play_fix", { entity: "no-such-entity", field: "mood", value: "calm" });
  expect(locked?.error).toBe(true);
  expect(linesOf(locked)[0]).toStartWith("It was not applied: ");
}, 30_000);

test("play_action records a money action at once, off screen with an Undo, and plays any other as the next turn, putting the page's line in the chat as the user's message and leaving the reply to the Author", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // A payment sent with no words is done at once: no message, no reply.
  const paid = await offer.call("play_action", { action: "pay", params: { to: "marcus_delgado", amount: 1500 } });
  expect(paid?.error).toBeUndefined();
  expect(linesOf(paid)[0]).toStartWith("The action pay is done at once, off screen, as the user's own edit; play_chip_answer takes it back with the id ");
  expect(receiptOf(paid)).toEqual({ changed: [`chat:${CHAT}:state`], changes: [] });
  expect(said(b).map((m) => m.role)).toEqual(["assistant"]);
  const undo = String(held(paid).undo);
  expect((await offer.call("play_chip_answer", { chip: undo, choice: "undo" }))?.error).toBeUndefined();

  // Any other plays a turn: its line is the user's message, and the scripted model writes the reply.
  const entry = (await view(b)).palette.entries.find((e) => e.action === "look_at_pontoon");
  expect(entry).toBeDefined();
  const option = (entry as unknown as { options: { params: JsonObject }[] }).options[0];
  const played = await offer.call("play_action", { action: "look_at_pontoon", params: option?.params ?? {} });
  expect(played?.error).toBeUndefined();
  const message = String(held(played).message);
  expect(linesOf(played)).toEqual([`The action look_at_pontoon is played as the next turn: its line is in the chat as the message ${message}, and the Author's reply is started.`]);
  expect(receiptOf(played)).toEqual({ changed: [`chat:${CHAT}:message:${message}`], changes: [] });
  await b.until("the reply to be written", () => (said(b).at(-1)?.content === "The lake goes quiet." ? true : null));
  const line = said(b).find((m) => m.id === message);
  expect(line).toMatchObject({ role: "user" });
  expect(line?.content).not.toBe("");

  // What the page refuses is told in its words, with nothing changed.
  const unknown = await offer.call("play_action", { action: "no-such-action" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)[0]).toStartWith("It was not applied: ");
}, 30_000);

test("play_timelapse plays a turn that skips time, as the palette's Timelapse does, and says where the chat offers none or the page refuses", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(linesOf(await offer.call("play_timelapse", {}))).toEqual(["Nothing was changed: give target, how far to skip, such as {\"type\": \"duration\", \"minutes\": 120}."]);

  const skipped = await offer.call("play_timelapse", { target: { type: "duration", minutes: 60 } });
  expect(skipped?.error).toBeUndefined();
  const message = String(held(skipped).message);
  expect(linesOf(skipped)).toEqual([`The timelapse is played as the next turn: its line is in the chat as the message ${message}, and the Author's reply is started.`]);
  expect(receiptOf(skipped)).toEqual({ changed: [`chat:${CHAT}:message:${message}`], changes: [] });
  await b.until("the reply to be written", () => (said(b).at(-1)?.role === "assistant" && said(b).length === 3 ? true : null));
  expect(said(b).find((m) => m.id === message)).toMatchObject({ role: "user" });
}, 30_000);

test("play_map_display sets how the chat's map shows as its own setting, and nothing of the story changes", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const before = (await b.page<{ settings: { key: string; value: JsonValue }[] }>("GET", `/api/v1/settings?chat=${CHAT}`)).body.settings.find((s) => s.key === "map.display")?.value;
  const other = before === "fog" ? "knowledge" : "fog";
  const set = await offer.call("play_map_display", { display: other });
  expect(set?.error).toBeUndefined();
  expect(linesOf(set)).toEqual([`The chat ${CHAT}'s map shows ${other} from now on. Nothing of the story or the chat's state changed.`]);
  expect(receiptOf(set)).toEqual({ changed: [`chat:${CHAT}:map.display`], changes: [] });
  expect(held(set)).toEqual({ chat: CHAT, display: other, before: before ?? null });
  const now = (await b.page<{ settings: { key: string; value: JsonValue }[] }>("GET", `/api/v1/settings?chat=${CHAT}`)).body.settings.find((s) => s.key === "map.display")?.value;
  expect(now).toBe(other);
  expect(said(b).map((m) => m.role)).toEqual(["assistant"]);
  expect(linesOf(await offer.call("play_map_display", { display: "shadow" }))).toEqual(["The map shows as knowledge or fog, not shadow. Nothing was changed."]);
});

test("play_journal, play_due, play_org and play_thing_use read what the Play page reads, as the player's character may see it", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of ["play_journal", "play_due", "play_org", "play_thing_use", "play_hold"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "player" });
  const entry = (await view(b)).palette.entries.find((e) => e.action === "look_at_pontoon");
  const option = (entry as unknown as { options: { params: JsonObject }[] }).options[0];
  await offer.call("play_action", { action: "look_at_pontoon", params: option?.params ?? {} });
  await b.until("the reply to be written", () => (said(b).at(-1)?.content === "The lake goes quiet." ? true : null));

  await b.until("the reply to be tied to the chat", async () => (await b.turns.store.user(USER).line(CHAT)).at(-1)?.turn);
  const notes = (await b.page<{ notes: JsonValue[] }>("GET", `/api/v1/chats/${CHAT}/state/journal`)).body.notes;
  const journal = await offer.call("play_journal", {});
  expect(journal?.error).toBeUndefined();
  expect(held(journal)).toEqual({ chat: CHAT, at: "", value: { chat: CHAT, notes } as never });
  expect(linesOf(journal)).toEqual([`The Journal's notes of the chat ${CHAT} are in the data.`]);
  expect(held(await offer.call("play_journal", { at: "/notes" })).value).toEqual(notes);

  const due = await offer.call("play_due", {});
  expect(due?.error, linesOf(due).join(" ")).toBeUndefined();
  expect(held(due)).toEqual({ chat: CHAT, at: "", value: (await b.page("GET", `/api/v1/chats/${CHAT}/state/due`)).body as never });
  expect(linesOf(await offer.call("play_due", { turn: "turn-nowhere" }))[0]).toStartWith("RPE did not do it, and nothing was changed:");

  // The starter world has no organization: the page answers none, and so does the tool.
  expect((await b.page("GET", `/api/v1/chats/${CHAT}/state/orgs/no-such-org`)).body).toEqual({ page: null } as never);
  const org = await offer.call("play_org", { org: "no-such-org" });
  expect(linesOf(org)).toEqual([`The player's character knows of no organization no-such-org in the chat ${CHAT}, or the chat plays no world.`]);
  expect(held(org)).toEqual({ chat: CHAT, org: "no-such-org", page: null });
  expect(linesOf(await offer.call("play_org", {}))).toEqual(["Nothing was read: give org, the organization's id."]);

  const use = await offer.call("play_thing_use", { thing: "pov_phone" });
  expect(use?.error).toBeUndefined();
  expect(held(use)).toEqual({ chat: CHAT, thing: "pov_phone", use: (await b.page<{ use: JsonValue }>("GET", `/api/v1/chats/${CHAT}/state/things/pov_phone/use`)).body.use as never });
  expect(linesOf(await offer.call("play_thing_use", {}))).toEqual(["Nothing was read: give thing, the thing's id."]);
}, 30_000);

test("play_hold holds a panel's press for the next message, and the same press again takes it back", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const entry = (await view(b)).palette.entries.find((e) => e.action === "look_at_pontoon");
  const option = (entry as unknown as { options: { params: JsonObject }[] }).options[0];
  const params = option?.params ?? {};
  const waiting = async () => (await b.page<{ requests: { kind: string; asked: { action: string } }[] }>("GET", `/api/v1/chats/${CHAT}/requests`)).body.requests;

  const held1 = await offer.call("play_hold", { action: "look_at_pontoon", params, from: "map" });
  expect(held1?.error).toBeUndefined();
  expect(linesOf(held1)).toEqual(["The press look_at_pontoon is held for the user's next message; nothing was played now."]);
  expect(receiptOf(held1)).toEqual({ changed: [`chat:${CHAT}:requests`], changes: [] });
  expect((await waiting()).map((r) => [r.kind, r.asked.action])).toEqual([["panel", "look_at_pontoon"]]);
  expect(said(b).map((m) => m.role)).toEqual(["assistant"]);

  const again = await offer.call("play_hold", { action: "look_at_pontoon", params, from: "map" });
  expect(linesOf(again)).toEqual(["The press look_at_pontoon was held already, so it is taken back; nothing waits for it now."]);
  expect(await waiting()).toEqual([]);

  const unknown = await offer.call("play_hold", { action: "no-such-action" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)[0]).toStartWith("RPE did not do it, and nothing was changed:");
  expect(linesOf(await offer.call("play_hold", {}))).toEqual(["Nothing was held: give action, one of the world's actions by its id."]);
}, 30_000);
