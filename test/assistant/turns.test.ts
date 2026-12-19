// The Assistant's `turns` family: a talk of a chat and a talk of no chat are each offered turns_list, turn_read, turn_usage,
// turn_change_undo and usage_read, and each calls what the Turns and Usage pages' routes call: a chat's turns, one turn's record with its
// folder, where its tokens went, one change of a turn undone as the user's own, and what a span of calls spent, in tokens. A turn that
// was joined to another is answered as the routes answer it. Played through the stand-in Lumiverse on the scripted model. Every name is
// invented.

import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { Answer } from "../turn/bed";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** An answer that makes one call, after an intent record. */
const calling = (name: string, args: JsonObject, text: string): Answer => ({ actor: "author", text, calls: [{ name, args }] });

/** A bed whose first turn records a scene (a change of the story record) and whose later turns only reply. */
async function bed(): Promise<TurnBed> {
  const answers = [calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [] }] }, "Open the scene."), ...Array.from({ length: 12 }, (_, i) => replying(`The light holds, the ${i + 1}th time.`))];
  const b = await openTurnBed({ global: "", answers });
  beds.push(b);
  return b;
}

/** The bed's chat plays a turn: its id. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

// Native Pi conversations live in the catalog. Exercise the retained request reader on
// an earlier turn folder, including the exact hash the request rebuilder verifies.
async function withRequest(b: TurnBed, turn: string) {
  const { session, id: run, received: at } = (await b.turns.runs.record(USER, turn))!;
  const scope = { user: USER, chat: CHAT, session, turn };
  const disk = (await b.turns.files.turnDisk(scope))!;
  const request = "transcripts/author.json";
  const body = { messages: [{ role: "user", text: "The sea is loud tonight. ".repeat(300) }], tools: [] };
  const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(body)).digest("hex");
  const agent = { id:"author", definition:"author" };
  await Bun.write(join(disk,request), JSON.stringify({ ...body,hash }));
  await Bun.write(join(disk,"turn.json"), JSON.stringify(scope));
  await Bun.write(join(disk,"trace.jsonl"), [
    { kind:"run_started", run:"turn", lead:"author" },
    { kind:"call_started", call:1, request },
  ].map((event,i) => JSON.stringify({ scope, agent, run, at:at+i, seq:i+1, event })).join("\n"));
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

/** One page route's answer: its body as JSON. */
async function page<T = JsonObject>(b: TurnBed, path: string): Promise<{ status: number; body: T }> {
  return await b.page<T>("GET", path);
}

test("a talk of a chat and a talk of no chat each find the five tools in the turns family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["turns_list", "turn_read"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "turn-reads" });
    for (const name of ["turn_usage", "turn_change_undo", "usage_read"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "turns" });
  }
  const companyOffer = await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" });
  expect(companyOffer.names).toContain("turn_read");
  expect(companyOffer.family("turn_read")).toBe("turn-reads");
  for (const name of ["turn_usage", "turn_change_undo", "usage_read"]) expect(companyOffer.names).not.toContain(name);
});

test("turns_list and turn_read give what the Turns page's routes give: the turns newest first a page at a time, and one overview with its folder and the requested run", async () => {
  const b = await bed();
  const first = await play(b, "I light the lamp.");
  const second = await play(b, "The lamp throws its light.");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  await withRequest(b, second);
  const route = await page<{ turns: { id: string }[]; more: boolean }>(b, `/api/v1/chats/${CHAT}/turns`);
  expect(route.body.turns.map((t) => t.id)).toEqual([second, first]);
  const listed = await offer.call("turns_list");
  expect(listed?.error).toBeUndefined();
  expect(linesOf(listed)).toEqual(["2 turns, newest first."]);
  expect(held(listed)).toEqual({ chat: CHAT, turns: route.body.turns as never, more: false });
  const one = await offer.call("turns_list", { limit: 1 });
  expect(linesOf(one)).toEqual(["1 turn, newest first; older ones follow: give the id of the last as `before`."]);
  const older = await offer.call("turns_list", { limit: 1, before: second });
  expect(held(older)).toMatchObject({ turns: [expect.objectContaining({ id: first })], more: false });

  const read = await offer.call("turn_read", { turn: second });
  expect(read?.error).toBeUndefined();
  const record = await page(b, `/api/v1/chats/${CHAT}/turns/${second}?trace=none`);
  const files = await page(b, `/api/v1/chats/${CHAT}/turns/${second}/files`);
  expect(held(read)).toEqual({ chat: CHAT, turn: record.body, files: files.body });
  const runs = Array.isArray(record.body.runs) ? record.body.runs.length : 0;
  expect(linesOf(read)[0]).toStartWith(`Turn ${second} is `);
  expect(linesOf(read)[0]).toContain(`it has ${runs} ${runs === 1 ? "run" : "runs"}`);
  // Read on from where a page has read to: the run and the record number are the route's.
  const named = Array.isArray(record.body.runs) && isObject(record.body.runs[0]) ? record.body.runs[0] : null;
  const traceRun = named === null ? null : named.run;
  if (typeof traceRun === "string") {
    const from = await offer.call("turn_read", { turn: second, run: traceRun, from: 2 });
    const viaPage = await page(b, `/api/v1/chats/${CHAT}/turns/${second}?run=${encodeURIComponent(traceRun)}&from=2`);
    const trace = viaPage.body.trace;
    expect(Array.isArray(trace)).toBe(true);
    const selected = Array.isArray(trace) ? trace.filter(row => isObject(row) && row.run === traceRun) : [];
    expect(selected.length).toBeGreaterThan(0);
    expect(held(from).turn).toEqual({ ...viaPage.body, trace: selected });
  }

  const unknown = await offer.call("turn_read", { turn: "no-such-turn" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no turn no-such-turn.`]);
  // A tool that works on a chat, in a talk of no chat, is answered by the kit; naming the chat is enough.
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("turns_list"))[0]).toStartWith("turns_list works on a chat");
  expect(held(await none.call("turns_list", { chat: CHAT })).turns).toEqual(route.body.turns as never);
}, 30_000);

test("turn_usage and usage_read give where the tokens went and what a span spent, in tokens, as the Usage page's routes do", async () => {
  const b = await bed();
  const first = await play(b, "I light the lamp.");
  const second = await play(b, "The lamp throws its light.");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const route = await page<{ agents: unknown[]; spent: { calls: number }; jobs: unknown[] }>(b, `/api/v1/chats/${CHAT}/turns/${second}/use`);
  const used = await offer.call("turn_usage", { turn: second });
  expect(used?.error).toBeUndefined();
  expect(held(used)).toEqual({ chat: CHAT, usage: route.body as never });
  const agents = route.body.agents.length;
  expect(linesOf(used)).toEqual([`Turn ${second}: ${agents} ${agents === 1 ? "agent" : "agents"} made ${route.body.spent.calls} model calls, and its runs started ${route.body.jobs.length} ${route.body.jobs.length === 1 ? "job" : "jobs"}. The figures are tokens, never money.`]);
  // Unpriced scripted calls carry null cost total (structured cost shape from RPH).
  expect((route.body.spent as { cost?: { total: number | null } }).cost?.total ?? null).toBeNull();

  // A span: the newest turns; the chat's; a stretch of time. As the page's route reads each, from either kind of talk.
  const some = await page<{ turns: number | null; total: { calls: number } }>(b, "/api/v1/usage?turns=5");
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const talk = await talkOffer(b, scope);
    const span = await talk.call("usage_read", { turns: 5 });
    expect(span?.error).toBeUndefined();
    expect(held(span)).toEqual({ usage: some.body as never });
    expect(linesOf(span)).toEqual([`What ${some.body.total.calls} model calls spent, over the newest ${some.body.turns} turns, in tokens, in all and by definition, operation, part, chat and day. Never money.`]);
  }
  const to = Date.now() + 60_000;
  const ofChat = await page<{ total: JsonValue }>(b, `/api/v1/usage?chat=${CHAT}&from=0&to=${to}&offset=-300`);
  const timed = await offer.call("usage_read", { chat: CHAT, from: 0, to, offset: -300 });
  const usage = held(timed).usage;
  if (!isObject(usage)) throw new Error("the answer carried no usage");
  expect(usage).toMatchObject({ turns: null });
  expect(usage.total).toEqual(ofChat.body.total);
  expect(first).not.toBe(second);

  const unknown = await offer.call("turn_usage", { turn: "no-such-turn" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no turn no-such-turn.`]);
}, 30_000);

test("turn_change_undo undoes one change of a turn as the user's own, refuses what the page refuses, and answers a joined turn with the turn it joined", async () => {
  const b = await bed();
  const first = await play(b, "I light the lamp.");
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const record = await page<{ changes: { lane: string; changes: { id: number; applied: boolean }[] }[] }>(b, `/api/v1/chats/${CHAT}/turns/${first}`);
  const change = record.body.changes.flatMap((l) => l.changes).find((c) => c.applied);
  expect(change).toBeDefined();

  const undone = await offer.call("turn_change_undo", { turn: first, change: String(change?.id) });
  expect(undone?.error).toBeUndefined();
  const data = held(undone);
  expect(data).toMatchObject({ chat: CHAT, turn: first, change: String(change?.id) });
  expect(Array.isArray(data.recorded) && data.recorded.length).toBeGreaterThan(0);
  expect(receiptOf(undone)).toEqual({ changed: [`turn:${first}:change:${change?.id}`], changes: [] });
  const card = await page<{ lanes: { changes: { id: string; undoneBy: string[] }[] }[] }>(b, `/api/v1/chats/${CHAT}/turns/${first}/card`);
  expect(card.body.lanes.flatMap((l) => l.changes).find((c) => c.id === String(change?.id))?.undoneBy.length).toBeGreaterThan(0);

  const missing = await offer.call("turn_change_undo", { turn: first, change: "999999" });
  expect(missing?.error).toBe(true);
  expect(linesOf(missing)).toEqual([`RPE did not do it, and nothing was changed: Turn ${first} has no change 999999.`]);
  expect(receiptOf(missing)).toBeUndefined();

  // A turn joined to another is answered as the fact it is, whichever tool asks for it.
  await b.app.writes.run(db => db.run("UPDATE turn SET joined = ? WHERE id = ?", ["turn-elsewhere", first]));
  for (const [name, args] of [["turn_read", { turn: first }], ["turn_usage", { turn: first }], ["turn_change_undo", { turn: first, change: String(change?.id) }], ["turns_list", { before: first }]] as const) {
    const joined = await offer.call(name, args);
    expect({ name, error: joined?.error, lines: linesOf(joined) }).toEqual({ name, error: true, lines: [`Turn ${first} was joined to turn turn-elsewhere: ask for turn turn-elsewhere instead.`] });
  }
}, 30_000);

test("turn_file_read reads a file of a turn's folder as the page does, in pieces where it is long, turn_request_read gives a model call's request, and usage_read_in reads in the rows", async () => {
  const b = await bed();
  const turn = await play(b, "I light the lamp.");
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect({ name: "turn_file_read", family: offer.family("turn_file_read") }).toEqual({ name: "turn_file_read", family: "turn-reads" });
  for (const name of ["turn_request_read", "usage_read_in"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "turns" });

  await withRequest(b, turn);
  const record = await page<{ runs: { requests: { file: string }[] }[] }>(b, `/api/v1/chats/${CHAT}/turns/${turn}`);
  const file = record.body.runs[0]?.requests[0]?.file ?? "";
  expect(file).toStartWith("transcripts/");
  const viaPage = await page<{ name: string; text: string }>(b, `/api/v1/chats/${CHAT}/turns/${turn}/files/${file}`);
  const small = await offer.call("turn_file_read", { turn, path: "turn.json" });
  expect(small?.error).toBeUndefined();
  expect(held(small)).toMatchObject({ chat: CHAT, turn, name: "turn.json" });
  expect(held(small).text).toBe((await page<{ text: string }>(b, `/api/v1/chats/${CHAT}/turns/${turn}/files/turn.json`)).body.text);
  expect(linesOf(small)).toEqual([`The file turn.json of the turn ${turn} is in the data.`]);

  // The model call's file is longer than the 6,000 characters one answer holds: its first piece, where to read on, and its last piece.
  const first = await offer.call("turn_file_read", { turn, path: file });
  expect(first?.error).toBeUndefined();
  const piece = held(first);
  expect(piece).toMatchObject({ chat: CHAT, turn, name: file, size: viaPage.body.text.length, offset: 0, next: 6_000 });
  expect(piece.text).toBe(viaPage.body.text.slice(0, 6_000));
  expect(linesOf(first)).toEqual([`Characters 0 to 6000 of the ${viaPage.body.text.length} of ${file}, turn ${turn}; the data gives where to read on.`]);
  const last = held(await offer.call("turn_file_read", { turn, path: file, offset: viaPage.body.text.length - 100 }));
  expect(last).toMatchObject({ next: null, text: viaPage.body.text.slice(-100) });

  const nowhere = await offer.call("turn_file_read", { turn, path: "nothing.md" });
  expect(nowhere?.error).toBe(true);
  expect(linesOf(nowhere)).toEqual([`RPE did not do it, and nothing was changed: Turn ${turn}'s folder has no file nothing.md.`]);
  const escaped = await offer.call("turn_file_read", { turn, path: "../chat.yml" });
  expect(escaped?.error).toBe(true);
  expect(linesOf(await offer.call("turn_file_read", { turn }))).toEqual(["Nothing was read: give turn, the turn's id, and path, the file's path below its folder."]);

  const request = await offer.call("turn_request_read", { turn, path: file, at: "/same" });
  expect(request?.error).toBeUndefined();
  const rebuilt = await page<{ name: string; same: boolean }>(b, `/api/v1/chats/${CHAT}/turns/${turn}/requests/${file}`);
  expect(rebuilt.body.same).toBe(true);
  expect(held(request)).toEqual({ chat: CHAT, turn, path: file, at: "/same", value: rebuilt.body.same });
  expect(linesOf(await offer.call("turn_request_read", { turn, path: "transcripts/none.json" }))[0]).toBe(`RPE did not do it, and nothing was changed: Turn ${turn}'s folder has no request transcripts/none.json.`);

  // Every turn already has its rows: nothing is added, and the answer says so.
  const readIn = await offer.call("usage_read_in", {});
  expect(readIn?.error).toBeUndefined();
  expect(held(readIn).read).toEqual({ turns: 0, jobs: 0, unread: 0, calls: 0, sent: 0, withoutParts: 0 });
  expect(linesOf(readIn)).toEqual(["0 turns and 0 jobs are read in: 0 calls are added as rows."]);
  expect(receiptOf(readIn)).toEqual({ changed: ["usage"], changes: [] });
}, 30_000);
