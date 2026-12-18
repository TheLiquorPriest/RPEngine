// The Assistant's `connections` family: a talk of a chat and a talk of no chat are each offered the six tools, and each calls the
// service the Connections page's routes call: the list with which agent runs on which, a test, the default, a change of name and
// model that leaves the key where it is, a removal, a tag check. No answer, no receipt and no log carries a key. The provider is a
// stand-in on a local port this test makes; every name and key is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { ConnectionShown, ConnectionsShown } from "../../src/app";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const KEY = "sk-invented-stand-in-key-4k5j6h7g";
const MODEL = "stand-in-model";

const beds: TurnBed[] = [];
const servers: { stop(close?: boolean): unknown }[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
  for (const s of servers.splice(0)) s.stop(true);
});

/** An OpenAI-compatible provider: it refuses the key, quoting it back, or answers in a stream, naming its model. */
function provider(mode: { refuse: boolean }): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const key = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (mode.refuse) return Response.json({ error: { message: `Incorrect API key provided: ${key.slice(0, 6)}${"*".repeat(20)}${key.slice(-4)}. You can find your key in your account. (Sent: ${key})` } }, { status: 401 });
      const chunk = (delta: Record<string, string>, finish: string | null): string => `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk({ role: "assistant", content: "Here." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/v1`;
}

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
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

/** A connection made through the page's route, with its key where it has one. */
async function made(b: TurnBed, name: string, baseUrl: string, key?: string): Promise<ConnectionShown> {
  const answer = await b.page<ConnectionShown>("POST", "/api/v1/connections", { connection: { name, provider: "openai-compatible", auth: key === undefined ? "none" : "key", baseUrl, model: MODEL, effort: "high", limits: { [MODEL]: { contextWindow: 32_000 } } }, ...(key === undefined ? {} : { key }) });
  expect(answer.status).toBe(200);
  return answer.body;
}

const pageList = async (b: TurnBed): Promise<ConnectionsShown> => (await b.page<ConnectionsShown>("GET", "/api/v1/connections")).body;

test("a talk of a chat and a talk of no chat each find the six tools in the connections family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["connections_list", "connection_test", "connection_default", "connection_set", "connection_remove", "connection_tag_check"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "connections" });
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("connection_remove");
});

test("connections_list lists what the Connections page lists, with which agent runs on which, and nothing of a key", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    const none = await offer.call("connections_list");
    expect(none?.error).toBeUndefined();
    expect(linesOf(none)).toEqual(["The user has no connection yet. A connection is added, with its key, on the Connections page."]);
  }
  const harbour = await made(b, "Harbour", provider({ refuse: false }), KEY);
  const quay = await made(b, "Quay", provider({ refuse: false }));
  const page = await pageList(b);
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    const answer = await offer.call("connections_list");
    expect(answer?.error).toBeUndefined();
    expect(linesOf(answer)).toEqual(["2 connections, each with whether a key is set (never the key), its model, and the agents that run on it; the default is named."]);
    const data = held(answer);
    expect(data.default).toBe(page.default);
    const connections = data.connections;
    if (!Array.isArray(connections)) throw new Error("no connections");
    expect(connections.map((c) => (isObject(c) ? [c.id, c.name, c.key, c.model ?? null, c.default] : null))).toEqual(JSON.parse(JSON.stringify(page.connections.map((c) => [c.id, c.name, c.key, c.model ?? null, c.default]))));
    // Which agent runs on which: each agent of the stack, with the connection it resolves to, and each connection with the agents on it.
    const agents = data.agents;
    if (!Array.isArray(agents)) throw new Error("no agents");
    expect(agents.length).toBeGreaterThan(0);
    const onDefault = agents.flatMap((a) => (isObject(a) && isObject(a.connection) && a.connection.id === page.default ? [a.agent] : []));
    expect(onDefault.length).toBeGreaterThan(0);
    const defaultRow = connections.find((c) => isObject(c) && c.id === page.default);
    expect(isObject(defaultRow) ? defaultRow.agents : null).toEqual(onDefault);
    expect(JSON.stringify(answer)).not.toContain(KEY);
  }
  expect([harbour.key, quay.key]).toEqual([{ set: true, waiting: false }, null]);
  expect(JSON.stringify(b.logged)).not.toContain(KEY);
});

test("connection_test says whether the provider answered and the model that did, by name or by id, and never carries the key", async () => {
  const b = await bed();
  const mode = { refuse: true };
  const harbour = await made(b, "Harbour", provider(mode), KEY);
  const offer = await talkOffer(b, TALK_OF_NONE);

  const refused = await offer.call("connection_test", { connection: "Harbour" });
  expect(refused?.error).toBeUndefined();
  expect(linesOf(refused)[0]).toMatch(/^Harbour did not answer \(\d+ ms\): 401: Incorrect API key provided: sk-inv/);
  expect(held(refused)).toMatchObject({ connection: harbour.id, name: "Harbour", ok: false, limits: null });
  mode.refuse = false;
  const answered = await offer.call("connection_test", { connection: harbour.id });
  expect(linesOf(answered)[0]).toMatch(new RegExp(`^Harbour answered in \\d+ ms, on the model ${MODEL}\\.$`));
  expect(held(answered)).toMatchObject({ ok: true, model: MODEL });
  for (const said of [JSON.stringify(refused), JSON.stringify(answered), JSON.stringify(b.logged)]) expect(said).not.toContain(KEY);

  const unknown = await offer.call("connection_test", { connection: "Nowhere" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual(["No connection is named or has the id Nowhere. connections_list gives the user's connections."]);
});

test("connection_default and connection_set do what the page's routes do: the default is chosen, the name and model change, and the key, the address and the limits stay", async () => {
  const b = await bed();
  const harbour = await made(b, "Harbour", provider({ refuse: false }), KEY);
  const quay = await made(b, "Quay", provider({ refuse: false }));
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const first = (await pageList(b)).default;

  const other = first === harbour.id ? quay : harbour;
  const chosen = await offer.call("connection_default", { connection: other.name });
  expect(chosen?.error).toBeUndefined();
  expect(linesOf(chosen)).toEqual([`${other.name} is now the default connection.`]);
  expect((await pageList(b)).default).toBe(other.id);
  expect(held(chosen)).toMatchObject({ connection: other.id, name: other.name, was: first });
  expect(receiptOf(chosen)).toEqual({ changed: [`connection:${other.id}`], changes: [] });
  // Put back: the answer names the connection that was the default.
  await offer.call("connection_default", { connection: first ?? "" });
  expect((await pageList(b)).default).toBe(first);

  const before = (await pageList(b)).connections.find((c) => c.id === harbour.id);
  const set = await offer.call("connection_set", { connection: "Harbour", name: "Lighthouse", model: "the-larger-model" });
  expect(set?.error).toBeUndefined();
  expect(linesOf(set)).toEqual(["Harbour is now named Lighthouse, on the model the-larger-model. Its key and its sign-in are as they were."]);
  expect(held(set)).toMatchObject({ before: { name: "Harbour", model: MODEL } });
  expect(receiptOf(set)).toEqual({ changed: [`connection:${harbour.id}`], changes: [] });
  const after = (await pageList(b)).connections.find((c) => c.id === harbour.id);
  expect(after).toMatchObject({ name: "Lighthouse", model: "the-larger-model", key: { set: true }, baseUrl: before?.baseUrl, effort: "high", provider: "openai-compatible", auth: "key", default: before?.default });
  expect(after?.limits).toEqual(before?.limits);
  // The key is still the one given: a test reaches the provider with it, and it is in no answer.
  expect(JSON.stringify(set)).not.toContain(KEY);

  // Only the model, then a blank one that takes the model away; nothing to change is said, not done.
  await offer.call("connection_set", { connection: harbour.id, model: MODEL });
  expect((await pageList(b)).connections.find((c) => c.id === harbour.id)).toMatchObject({ name: "Lighthouse", model: MODEL });
  await offer.call("connection_set", { connection: harbour.id, model: "" });
  expect((await pageList(b)).connections.find((c) => c.id === harbour.id)?.model).toBeUndefined();
  const nothing = await offer.call("connection_set", { connection: harbour.id });
  expect(nothing?.error).toBe(true);
  expect(linesOf(nothing)).toEqual(["Nothing was changed on Lighthouse: give a new `name` or a `model`."]);
  expect(JSON.stringify(b.logged)).not.toContain(KEY);
});

test("connection_remove removes the connection and its key as the page's route does, and says so in its receipt", async () => {
  const b = await bed();
  const harbour = await made(b, "Harbour", provider({ refuse: false }), KEY);
  await made(b, "Quay", provider({ refuse: false }));
  const offer = await talkOffer(b, TALK_OF_NONE);
  const removed = await offer.call("connection_remove", { connection: "Harbour" });
  expect(removed?.error).toBeUndefined();
  expect(linesOf(removed)).toEqual(["Harbour is removed, and its key with it."]);
  expect(receiptOf(removed)).toEqual({ changed: [`connection:${harbour.id}`], changes: [] });
  expect((await pageList(b)).connections.map((c) => c.name)).toEqual(["Quay"]);
  const again = await offer.call("connection_remove", { connection: "Harbour" });
  expect(again?.error).toBe(true);
  expect(linesOf(again)[0]).toStartWith("No connection is named or has the id Harbour.");
  expect(JSON.stringify([removed, again, b.logged])).not.toContain(KEY);
});

test("connection_tag_check asks for the check as the page's route does: its job, or why none was started", async () => {
  const b = await bed();
  const harbour = await made(b, "Harbour", provider({ refuse: false }), KEY);
  const offer = await talkOffer(b, TALK_OF_NONE);
  const answer = await offer.call("connection_tag_check", { connection: "Harbour" });
  const said = linesOf(answer)[0] ?? "";
  if (answer?.error === true) {
    // Where RPE starts no job (jobs off, a limit reached) the answer is the page's: its refusal in the data, and nothing is changed.
    expect(said).toStartWith("The tag check of Harbour was not started (");
    expect(held(answer)).toMatchObject({ connection: harbour.id, refusal: { refused: expect.any(String) } });
    expect(receiptOf(answer)).toBeUndefined();
  } else {
    const job = held(answer).job;
    expect(isObject(job) ? job.id : null).toEqual(expect.any(String));
    expect(said).toBe(`The tag check of Harbour is started as the job ${isObject(job) ? job.id : ""}. Its result shows on the connection when the job has ended.`);
    expect(receiptOf(answer)).toEqual({ changed: [`job:${isObject(job) ? job.id : ""}`], changes: [] });
  }
  const unknown = await offer.call("connection_tag_check", { connection: "Nowhere" });
  expect(unknown?.error).toBe(true);
});
