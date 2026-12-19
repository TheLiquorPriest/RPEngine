// The Assistant's `service` family: a talk of a chat and a talk of no chat are each offered the five tools; they say what the Runtime
// page's routes say (how RPE runs, its log, its timings, the builds it knows of) and what `rpe status` says (the data folder, the
// database's migrations, the Lumiverse RPE is set to), the log is narrowed by level, area, chat, turn, job and words and given
// `assistant.logLines` lines unless a call names a number, a chat's diagnostics are its log of warn or worse and its timings, and update_check
// reads what RPE knows and restarts nothing; memory_free frees what can be freed now, as the page's press does, and answers the
// figures before and after. No answer and no log line carries a key or a token. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const SECRET = "rpe_invented-secret-key-value-4k5j6h7g";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(global = ""): Promise<TurnBed> {
  const b = await openTurnBed({ global, answers: [replying("The lamp burns low.")] });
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

function objectAt(value: JsonValue | undefined): JsonObject {
  if (!isObject(value)) throw new Error("not an object");
  return value;
}

/** The lines of a log answer, as the route gives them: each without the time the tool also words. */
function bare(lines: JsonValue | undefined): JsonValue[] {
  return (Array.isArray(lines) ? lines : []).map((l) => {
    const { time: _, ...rest } = objectAt(l);
    return rest;
  });
}

const FAMILY = ["service_status", "service_log", "service_diagnostics", "update_check", "memory_free"];

test("a talk of a chat and a talk of no chat are each offered the five tools of the service family, and a turn's run is offered none", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of FAMILY) expect({ name, family: offer.family(name) }).toEqual({ name, family: "service" });
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("service_status");
});

test("service_status says what the Runtime page and rpe status say, and names no key", async () => {
  const b = await bed();
  const route = (await b.page<JsonObject>("GET", "/api/v1/service")).body;
  const extension = (await b.page<JsonObject>("GET", "/api/v1/status/extension")).body;
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const answer = await (await talkOffer(b, scope)).call("service_status");
    expect(answer?.error).toBeUndefined();
    const data = held(answer);
    expect(data).toMatchObject({ runs: route.runs, unit: route.unit, build: route.build, listens: route.listens, restart: route.restart, fellBack: route.fellBack, since: route.since });
    expect(data.sinceAt).toBe(new Date(route.since as number).toISOString());
    expect(objectAt(data.data)).toMatchObject({ folder: b.app.paths.root });
    expect(objectAt(data.data).files).toBeGreaterThan(0);
    expect(objectAt(data.data).bytes).toBeGreaterThan(0);
    const database = objectAt(data.database);
    expect(database.file).toBe(b.app.pg.status().transport === "unix-socket" ? b.app.pg.handle.socketDir! : b.app.pg.handle.database);
    expect(database.bytes).toBeGreaterThan(0);
    expect(database.tables).toContainEqual({ area: "app", version: expect.any(Number) });
    expect(database.ranAtStart).toHaveLength(b.app.migrated.applied.length);
    expect(database.copy).toBe(b.app.migrated.backup);
    expect(data.lumiverse).toEqual({ url: b.app.config.lumiverse.url, user: USER });
    expect(data.extension).toEqual(extension as never);
    expect(linesOf(answer)).toHaveLength(1);
    expect(linesOf(answer)[0]).toStartWith(`RPE ${String(route.build)} runs ${String(route.runs)}, since ${new Date(route.since as number).toISOString()}; where a restart onto a new build stands: ${String(route.restart)}. Its data folder holds `);
    expect(linesOf(answer)[0]).toContain(`It is set to the Lumiverse at ${b.app.config.lumiverse.url}`);
  }
});

test("service_log reads the lines the log route reads, narrowed by level, area, chat, turn, job and words, and gives assistant.logLines lines when no number is named", async () => {
  const b = await bed("assistant:\n  logLines: 3\n");
  b.app.log.info("The lamp room is lit.", { area: "lamps", chat: CHAT });
  b.app.log.warn("The wick is damp.", { area: "lamps", chat: CHAT, turn: "turn-one" });
  b.app.log.error("The oil ran out, and the sign-in was refused.", { area: "oil", job: "job-one", token: SECRET, detail: `Bearer ${SECRET}` });
  const offer = await talkOffer(b, TALK_OF_NONE);

  const lamps = await offer.call("service_log", { area: "lamps" });
  expect(lamps?.error).toBeUndefined();
  const route = (await b.page<{ lines: JsonValue[]; kept: number }>("GET", "/api/v1/service/log?area=lamps")).body;
  expect(bare(held(lamps).lines)).toEqual(route.lines);
  expect(route.lines).toHaveLength(2);
  expect(held(lamps).kept).toBe(route.kept);
  expect(linesOf(lamps)).toEqual([`2 lines of RPE's log, the newest first, those that match; it keeps ${route.kept} lines in all.`]);

  for (const [args, query] of [
    [{ level: "warn" }, "level=warn"],
    [{ chat: CHAT }, `chat=${CHAT}`],
    [{ turn: "turn-one" }, "turn=turn-one"],
    [{ job: "job-one" }, "job=job-one"],
  ] as const) {
    const said = await offer.call("service_log", { ...args, limit: 1000 });
    const asked = (await b.page<{ lines: JsonValue[] }>("GET", `/api/v1/service/log?${query}`)).body;
    expect(bare(held(said).lines)).toEqual(asked.lines);
    expect(asked.lines.length).toBeGreaterThan(0);
  }

  // Words: every one, in any case, in the message, the area or what it carried.
  const wick = await offer.call("service_log", { words: "WICK damp" });
  expect(bare(held(wick).lines).map((l) => objectAt(l).message)).toEqual(["The wick is damp."]);
  const nothing = await offer.call("service_log", { words: "no such words as these" });
  expect(linesOf(nothing)).toEqual([`No line of RPE's log matches. It keeps ${route.kept} lines in all, and an older line is gone.`]);

  // The setting's three lines when no number is named, and the call's own number when one is.
  for (let i = 0; i < 6; i++) b.app.log.info(`Lamp ${i} is lit.`, { area: "many" });
  const given = await offer.call("service_log", {});
  expect(held(given).lines).toHaveLength(3);
  expect(linesOf(given)[0]).toContain("more matched than are given");
  expect(held(await offer.call("service_log", { limit: 5 })).lines).toHaveLength(5);
  expect(held(await offer.call("service_log", { area: "many", limit: 2 }))).toMatchObject({ matched: 6, lines: [{ message: "Lamp 5 is lit." }, { message: "Lamp 4 is lit." }] });

  // No secret is in a line, whether it was a field named like one or a text that looks like one.
  const oil = await offer.call("service_log", { area: "oil" });
  expect(JSON.stringify(oil)).not.toContain(SECRET);
  expect(JSON.stringify(held(oil).lines)).toContain("[hidden]");
});

test("service_diagnostics gives a chat's log of warn or worse and its timings as the page's routes give them, and needs the chat in a talk of no chat", async () => {
  const b = await bed();
  b.host.send(CHAT, "I light the lamp.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
  b.app.log.info("The lamp is lit.", { area: "lamps", chat: CHAT });
  b.app.log.warn("The wick is damp.", { area: "lamps", chat: CHAT });
  b.app.log.warn("A lamp of another chat is out.", { area: "lamps", chat: "another-chat" });

  const timings = (await b.page<{ turns: number; parts: JsonValue[] }>("GET", `/api/v1/service/timings?chat=${CHAT}`)).body;
  expect(timings.turns).toBe(1);
  const log = (await b.page<{ lines: JsonValue[]; kept: number }>("GET", `/api/v1/service/log?chat=${CHAT}&level=warn`)).body;
  const answer = await (await talkOffer(b, TALK_OF_CHAT)).call("service_diagnostics");
  expect(answer?.error).toBeUndefined();
  const data = held(answer);
  expect(data.chat).toBe(CHAT);
  expect(objectAt(data.timings)).toEqual(timings as never);
  expect(bare(objectAt(data.log).lines)).toEqual(log.lines);
  expect(log.lines).toHaveLength(1);
  expect(linesOf(answer)).toEqual([`Chat ${CHAT} has 1 line of warn or worse in RPE's log, and 1 turn timed. The data gives the lines and each part of a turn with its middle, slowest and latest time.`]);

  // A chat with nothing of warn or worse says so, and says whether it was timed.
  const clear = await (await talkOffer(b, TALK_OF_NONE)).call("service_diagnostics", { chat: "a-quiet-chat" });
  expect(linesOf(clear)).toEqual(["Chat a-quiet-chat has no line of warn or worse in RPE's log, and no turn of it is timed."]);
  expect(objectAt(held(clear).timings)).toEqual({ turns: 0, parts: [] });

  const needs = await (await talkOffer(b, TALK_OF_NONE)).call("service_diagnostics");
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("service_diagnostics works on a chat");
});

test("update_check says what RPE knows of its builds, reads no file and restarts nothing, and never carries a key", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  // The bed's extension is a build of its own; here it says it is the one RPE runs.
  b.app.builds.registered(b.app.version);
  const route = (await b.page<{ builds: JsonObject }>("GET", "/api/v1/status/builds")).body.builds;
  expect(route.agree).toBe(true);

  const none = await offer.call("update_check");
  expect(none?.error).toBeUndefined();
  // The runtime route additionally probes file identities. This read uses the cached build status.
  const { identities, ...status } = route;
  expect(identities).toBeDefined();
  expect(held(none)).toEqual({ newer: false, ...status } as never);
  expect(linesOf(none)).toEqual([`RPE runs build ${String(route.running)} and knows of no newer one: ${String(route.words)}`]);

  // The extension says it is another build: a newer one is known, and RPE is told nothing to restart onto.
  b.app.builds.registered("another-build");
  const newer = await offer.call("update_check");
  expect(held(newer)).toMatchObject({ newer: true, running: route.running, extension: "another-build", agree: false });
  expect(linesOf(newer)[0]).toStartWith(`RPE runs build ${String(route.running)} and knows of a newer one: `);
  expect(b.app.builds.status().restart).toBe(route.restart as never);
  expect(await b.app.builds.busy()).toBe(0);
});

test("memory_free frees what can be freed now, as the Runtime page's press does, and answers the figures before and after", async () => {
  const b = await bed();
  const route = (await b.page<JsonObject>("POST", "/api/v1/service/memory/free")).body;
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const answer = await (await talkOffer(b, scope)).call("memory_free");
    expect(answer?.error).toBeUndefined();
    const data = held(answer);
    // The same figures the route answers, each a number of bytes, before and after one full collection.
    expect(Object.keys(data).sort()).toEqual(Object.keys(route).sort());
    for (const at of ["before", "after"]) expect(Object.keys(objectAt(data[at])).sort()).toEqual(Object.keys(objectAt(route[at])).sort());
    expect(objectAt(data.after).holds).toBeGreaterThan(0);
    expect(typeof data.ms).toBe("number");
    expect(linesOf(answer)[0]).toStartWith(`RPE ran a full collection of its memory in ${String(data.ms)} ms: it held ${String(objectAt(data.before).holds)} bytes before and holds ${String(objectAt(data.after).holds)} now`);
  }
});

test("no answer, and no line of the log, carries the key RPE holds for its Lumiverse sign-in", async () => {
  const b = await bed();
  const signIn = (await b.app.secrets.read("lumiverse")) as { token?: string } | null;
  expect(typeof signIn?.token).toBe("string");
  const token = signIn?.token ?? "";
  // The log is told a line that names the token, as a fault might: the log route hides it, so the tools give it hidden.
  b.app.log.warn("A sign-in was refused.", { chat: CHAT, token, detail: `Bearer ${token}` });
  const before = b.logged.length;
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const said: unknown[] = [];
  for (const [name, args] of [["service_status", {}], ["service_log", { limit: 1000 }], ["service_diagnostics", {}], ["update_check", {}]] as const) said.push(await offer.call(name, args));
  for (const answer of said) expect(JSON.stringify(answer)).not.toContain(token);
  expect(JSON.stringify(said)).toContain("[hidden]");
  // What the tools themselves logged, while they answered, carries none either.
  expect(JSON.stringify(b.logged.slice(before))).not.toContain(token);
});
