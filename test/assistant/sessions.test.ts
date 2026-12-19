// The Assistant's `sessions` family: a talk of a chat and a talk of no chat are each offered the six tools; they list and read what the
// Sessions page's routes list and read, close the Author's open scene as the user's own change and open it again with the change the
// close gave, ask for a compaction and undo one, and refuse in RPE's words what the page refuses. A tool that works on a chat, in a talk
// of no chat, is answered by the kit. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { Answer } from "../turn/bed";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** An answer that makes one call, after an intent record where one is given. */
const calling = (name: string, args: JsonObject, text: string): Answer => ({ actor: "author", text, calls: [{ name, args }] });

/** A prior archived story and a live company whose first turn opens a scene. */
async function sceneBed(): Promise<TurnBed> {
  // Every call of every run takes the next answer, whichever agent makes it: the first turn's calls, and then as many replies as the turns after it ask for.
  const answers = [calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [] }] }, "Open the scene."), ...Array.from({ length: 12 }, (_, i) => replying(`The light holds, the ${i + 1}th time.`))];
  const b = await openTurnBed({ global: "", answers });
  beds.push(b);
  const { catalog } = b.composition.rph()!.daemon;
  const prior = await catalog.createSession({ kind: "story", scope: { user: USER, chat: CHAT } });
  await catalog.archiveSession(prior.id, true);
  return b;
}

async function play(b: TurnBed, said: string): Promise<void> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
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

interface SessionRow {
  id: string;
  kind: string;
  state: string;
  turns: number;
  scene?: string;
}

const pageSessions = async (b: TurnBed, query = ""): Promise<{ items: SessionRow[]; next: string | null }> => {
  const page = await b.page<{ items: SessionRow[]; next: string | null }>("GET", `/api/v1/chats/${CHAT}/sessions${query}`);
  expect(page.status).toBe(200);
  return page.body;
};

const pageSession = async (b: TurnBed, id: string): Promise<SessionRow> => (await b.page<{ session: SessionRow }>("GET", `/api/v1/chats/${CHAT}/sessions/${id}`)).body.session;

test("a talk of a chat and a talk of no chat each find the sessions tools and turn-reads in their right families", async () => {
  const b = await sceneBed();
  const sessionTools = ["session_close", "session_reopen", "session_compact", "session_uncompact", "session_say", "session_tidy", "session_let_go", "session_pause", "session_stop", "sessions_housekeeping"];
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["sessions_list", "session_read"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "turn-reads" });
    for (const name of sessionTools) expect({ name, family: offer.family(name) }).toEqual({ name, family: "sessions" });
  }
  const companyOffer = await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" });
  for (const name of sessionTools) expect(companyOffer.names).not.toContain(name);
  for (const name of ["sessions_list", "session_read"]) expect(companyOffer.family(name)).toBe("turn-reads");
});

test("sessions_list and session_read give what the Sessions page's routes give, a page at a time and in each carry mode", async () => {
  const b = await sceneBed();
  await play(b, "I light the lamp.");
  await play(b, "The lamp throws its light.");
  const page = await pageSessions(b);
  const scenes = page.items.filter((s) => s.kind === "scene");
  expect(scenes.map((s) => s.state).sort()).toEqual(["closed", "open"]);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const listed = await offer.call("sessions_list");
  expect(listed?.error).toBeUndefined();
  expect(linesOf(listed)).toEqual([`${page.items.length} sessions, in the order they were opened.`]);
  expect(held(listed)).toEqual({ chat: CHAT, items: page.items as never, next: null });
  const first = await offer.call("sessions_list", { limit: 1 });
  expect(linesOf(first)).toEqual(["1 session, in the order they were opened; `next` is the id to give as `after` for the rest."]);
  const afterFirst = await pageSessions(b, "?limit=1");
  expect(held(first)).toEqual({ chat: CHAT, items: afterFirst.items as never, next: afterFirst.items[0]?.id ?? null });
  const second = await offer.call("sessions_list", { limit: 1, after: afterFirst.items[0]?.id ?? "" });
  expect(held(second)).toMatchObject({ items: [expect.objectContaining({ id: page.items[1]?.id })], next: page.items.length > 2 ? page.items[1]?.id : null });

  const open = scenes.find(s => s.state === "open");
  for (const carry of ["continuing", "records", "nothing"] as const) {
    const read = await offer.call("session_read", { session: open?.id ?? "", carry });
    expect(read?.error).toBeUndefined();
    const route = await b.page<JsonObject>("GET", `/api/v1/chats/${CHAT}/sessions/${open?.id}?carry=${carry}`);
    expect(held(read)).toEqual({ chat: CHAT, ...route.body });
    expect(linesOf(read)).toEqual([`Session ${open?.id} (scene, open) has played 2 turns. Its next turn would carry what the data gives for the carry mode ${carry}; it has 0 compactions.`]);
  }
  // No mode named: continuing, as the page's.
  expect(held(await offer.call("session_read", { session: open?.id ?? "" })).carry).toBe("continuing");

  const unknown = await offer.call("session_read", { session: "no-such-session" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no session no-such-session.`]);
  const needs = await (await talkOffer(b, TALK_OF_NONE)).call("sessions_list");
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("sessions_list works on a chat");
  // Naming the chat is enough in a talk of no chat.
  expect(held(await (await talkOffer(b, TALK_OF_NONE)).call("sessions_list", { chat: CHAT })).items).toEqual(page.items as never);
});

test("session_close closes the Author's open scene as the user's own change and session_reopen takes it back with the change the close gave; the page's refusals are RPE's words", async () => {
  const b = await sceneBed();
  await play(b, "I light the lamp.");
  const scenes = (await pageSessions(b)).items.filter((s) => s.kind === "scene");
  const open = scenes.find(s => s.state === "open"), closedBefore = scenes.find(s => s.state === "closed");
  expect(open).toMatchObject({ state: "open" });
  expect(typeof open?.scene).toBe("string");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const closed = await offer.call("session_close", { session: open?.id ?? "" });
  expect(closed?.error).toBeUndefined();
  const data = held(closed);
  expect(data.change).toEqual(expect.any(Number));
  expect(data.scene).toBe(open?.scene as never);
  expect(linesOf(closed)).toEqual([`Session ${open?.id} is closed as the user's own change: the change ${data.change} in the story record, which session_reopen takes back.`]);
  expect(receiptOf(closed)).toEqual({ changed: [`session:${open?.id}`], changes: [] });
  expect(await pageSession(b, open?.id ?? "")).toMatchObject({ state: "closed", closedHow: "user" });

  // Closed already, a session that is not a scene's, one the chat does not have.
  for (const [session, said] of [
    [open?.id ?? "", `Session ${open?.id} is closed already.`],
    [closedBefore?.id ?? "", `Session ${closedBefore?.id} is closed already.`],
    ["no-such-session", `Chat ${CHAT} has no session no-such-session.`],
  ] as const) {
    const refused = await offer.call("session_close", { session });
    expect({ session, error: refused?.error }).toEqual({ session, error: true });
    expect(linesOf(refused)).toEqual([`RPE did not do it, and nothing was changed: ${said}`]);
    expect(receiptOf(refused)).toBeUndefined();
  }

  const reopened = await offer.call("session_reopen", { session: open?.id ?? "", change: data.change as number });
  expect(reopened?.error).toBeUndefined();
  expect(linesOf(reopened)).toEqual([`Session ${open?.id} is open again, and the change ${data.change} is taken back.`]);
  expect(receiptOf(reopened)).toEqual({ changed: [`session:${open?.id}`], changes: [] });
  expect(await pageSession(b, open?.id ?? "")).toMatchObject({ state: "open" });
  const again = await offer.call("session_reopen", { session: open?.id ?? "" });
  expect(again?.error).toBe(true);
  expect(linesOf(again)).toEqual([`RPE did not do it, and nothing was changed: Session ${open?.id} is open.`]);

  // The scene can be closed once more after it was opened again.
  expect((await offer.call("session_close", { session: open?.id ?? "" }))?.error).toBeUndefined();
});

test("session_compact asks for a compaction as the page does, says when there is nothing to compact, and session_uncompact answers the session's compactions", async () => {
  const b = await sceneBed();
  await play(b, "I light the lamp.");
  await play(b, "The lamp throws its light.");
  const open = (await pageSessions(b)).items.find(s => s.kind === "scene" && s.state === "open");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // RPH keeps the newest 6 turns whole by default: with 2 turns played there is nothing to fold, and nothing is changed.
  const nothing = await offer.call("session_compact", { session: open?.id ?? "" });
  expect(nothing?.error).toBeUndefined();
  expect(linesOf(nothing)).toEqual([`There is nothing to compact in session ${open?.id} yet. It has played 2 turns, and the newest 6 are always kept as they were (the setting \`compaction.keepTurns\`), so a compaction waits until more than 6 of its turns have no summary. Nothing was changed.`]);
  expect(held(nothing)).toMatchObject({ asked: false, already: false, turns: 2, kept: 6 });
  expect(receiptOf(nothing)).toBeUndefined();
  expect(await pageSession(b, open?.id ?? "")).not.toHaveProperty("compactAsked");

  // With the setting at 0 the turn can be folded: the compaction is asked for, and asked for again is said so.
  const set = await (await talkOffer(b, TALK_OF_NONE)).call("settings_set", { key: "compaction.keepTurns", value: 0 });
  expect(set?.error).toBeUndefined();
  const asked = await offer.call("session_compact", { session: open?.id ?? "" });
  expect(linesOf(asked)).toEqual([`Compaction of session ${open?.id} is asked for: it runs at the session's next turn, the Author first given its chance to save what it wants kept.`]);
  expect(held(asked)).toMatchObject({ asked: true, already: false, turns: 2, kept: 0 });
  expect(receiptOf(asked)).toEqual({ changed: [`session:${open?.id}`], changes: [] });
  expect(await pageSession(b, open?.id ?? "")).toMatchObject({ compactAsked: true });
  const already = await offer.call("session_compact", { session: open?.id ?? "" });
  expect(linesOf(already)).toEqual([`Compaction of session ${open?.id} was asked for already: it runs at the session's next turn.`]);
  expect(held(already)).toMatchObject({ asked: true, already: true });
  expect(receiptOf(already)).toBeUndefined();

  // A closed session is not compacted: RPE's words.
  const closedSession = (await pageSessions(b)).items.find(s => s.state === "closed");
  const refused = await offer.call("session_compact", { session: closedSession?.id ?? "" });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)).toEqual([`RPE did not do it, and nothing was changed: Session ${closedSession?.id} is closed: only an open session is compacted.`]);

  // None has run yet, so there is none to undo: the session's compactions are answered as they stand.
  const route = await b.page<{ compactions: JsonValue[] }>("POST", `/api/v1/chats/${CHAT}/sessions/${open?.id}/uncompact`, { id: "no-such-compaction" });
  const uncompacted = await offer.call("session_uncompact", { session: open?.id ?? "", compaction: "no-such-compaction" });
  expect(uncompacted?.error).toBeUndefined();
  expect(held(uncompacted)).toEqual({ chat: CHAT, session: open?.id ?? "", compactions: route.body.compactions as never });
  expect(linesOf(uncompacted)).toEqual([`Undoing the compaction no-such-compaction of session ${open?.id} was asked of RPE; the session's compactions now stand as the data gives them (${route.body.compactions.length}).`]);
  await play(b, "I turn the lamp down.");
  expect(await pageSession(b, open?.id ?? "")).not.toHaveProperty("compactAsked");
});
