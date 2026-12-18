// The Assistant's `rulefiles` family: a talk of a chat and a talk of no chat are each offered the five tools, and each reads and
// switches what the Rules page's routes read and switch: the rules of a stack with whether each is in force, the facts a trigger can
// name, the log of firings, a rule tried on a past turn, and a rule switched on or off at the chat's level or the global one. Every
// name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [replying("The tide turns.")] });
  beds.push(b);
  return b;
}

/** The bed's chat plays one turn: its id. */
async function play(b: TurnBed): Promise<string> {
  b.host.send(CHAT, "I watch the harbour.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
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

interface RuleRow {
  name: string;
  inForce: boolean;
  why?: string;
  level: string;
}

/** What the Rules page's route lists, for a chat's stack or (none) the shipped and global levels. */
async function pageRules(b: TurnBed, chat: string | null): Promise<RuleRow[]> {
  const page = await b.page<{ rules: RuleRow[] }>("GET", `/api/v1/rules${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  return page.body.rules;
}

/** A shipped rule that is in force at the shipped level, which a test switches. */
const RULE = "memory-late";

test("a talk of a chat and a talk of no chat each find the five tools in the rulefiles family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["rules_list", "rule_facts", "rule_firings", "rule_test", "rule_switch"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "rulefiles" });
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("rule_switch");
});

test("rules_list and rule_facts give what the Rules page's routes give: the chat's stack at its levels, the shipped and global levels at the global one", async () => {
  const b = await bed();
  const ofChat = await pageRules(b, CHAT);
  const shared = await pageRules(b, null);
  expect(shared.length).toBeGreaterThan(0);
  const chat = await talkOffer(b, TALK_OF_CHAT);
  const none = await talkOffer(b, TALK_OF_NONE);

  const listed = await chat.call("rules_list");
  expect(listed?.error).toBeUndefined();
  expect(linesOf(listed)).toEqual([`${ofChat.length} rules, each with whether it is in force and, where it is not, why.`]);
  expect(held(listed)).toEqual({ chat: CHAT, rules: ofChat as never });
  for (const answer of [await chat.call("rules_list", { level: "global" }), await none.call("rules_list")]) expect(held(answer)).toEqual({ chat: null, rules: shared as never });

  const facts = (await b.page<{ facts: unknown[] }>("GET", `/api/v1/rules/facts?chat=${CHAT}`)).body.facts;
  const sharedFacts = (await b.page<{ facts: unknown[] }>("GET", "/api/v1/rules/facts")).body.facts;
  expect(facts.length).toBeGreaterThan(0);
  const withValues = await chat.call("rule_facts");
  expect(linesOf(withValues)).toEqual([`${facts.length} facts a trigger can name, each with its value in this chat where RPE counts it.`]);
  expect(held(withValues)).toEqual({ chat: CHAT, facts: facts as never });
  const without = await none.call("rule_facts");
  expect(linesOf(without)).toEqual([`${sharedFacts.length} facts a trigger can name; no chat is named, so no value is given.`]);
  expect(held(without)).toEqual({ chat: null, facts: sharedFacts as never });
});

test("rule_firings reads the log a page reads, newest first, a page at a time, by rule and by cursor", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const none = await offer.call("rule_firings");
  expect(none?.error).toBeUndefined();
  expect(linesOf(none)).toEqual(["No rule has fired in this chat."]);

  // Three firings of two rules, kept as RPE keeps what RPH tells it.
  const firing = (rule: string) => JSON.stringify({ rule, path: `@shipped/.rules/${rule}.md`, level: "shipped", moment: "run-end", agent: { id: "agent-1", definition: "author" }, action: "remind" });
  await b.app.writes.run(async (db) => {
    for (const [rule, at] of [["reply-missing", 1_000], ["memory-late", 2_000], ["reply-missing", 3_000]] as const) {
      await db.run('INSERT INTO rule_firing ("user", chat, turn, job, rule, body, at) VALUES ($1, $2, NULL, NULL, $3, $4, $5)', [USER, CHAT, rule, firing(rule), at]);
    }
  });
  const page = await b.page<{ items: { id: string; at: number }[]; next: string | null }>("GET", `/api/v1/chats/${CHAT}/rules/firings`);
  expect(page.body.items.map((i) => i.at)).toEqual([3_000, 2_000, 1_000]);
  const all = await offer.call("rule_firings");
  expect(linesOf(all)).toEqual(["3 firings, newest first."]);
  expect(held(all)).toEqual({ chat: CHAT, items: page.body.items as never, next: null });

  const some = await offer.call("rule_firings", { limit: 2 });
  expect(linesOf(some)).toEqual(["2 firings, newest first; `next` is the cursor of the older ones."]);
  const cursor = held(some).next;
  expect(cursor).toBe(page.body.items[1]?.id);
  const older = await offer.call("rule_firings", { limit: 2, cursor: cursor as string });
  expect(held(older)).toEqual({ chat: CHAT, items: [page.body.items[2]] as never, next: null });
  const byRule = await offer.call("rule_firings", { rule: "reply-missing" });
  expect(held(byRule)).toEqual({ chat: CHAT, items: [page.body.items[0], page.body.items[2]] as never, next: null });
  expect(linesOf(await offer.call("rule_firings", { rule: "no-such-rule" }))).toEqual(["No rule has fired in this chat by the name no-such-rule."]);

  // A cursor that is no firing's id is refused in the route's words, and a talk of no chat must name the chat.
  const refused = await offer.call("rule_firings", { cursor: "later" });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)).toEqual(["RPE did not do it, and nothing was changed: later is no firing's id."]);
  const needs = await (await talkOffer(b, TALK_OF_NONE)).call("rule_firings");
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("rule_firings works on a chat");
});

test("rule_test runs a rule against a turn already played and says whether it would have fired, as the page's Test does, and refuses in words what the page refuses", async () => {
  const b = await bed();
  const turn = await play(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // The page's own answer: a long route, read from the answers route once done.
  const started = await b.page<{ answer: string }>("POST", `/api/v1/chats/${CHAT}/rules/${RULE}/test`, { turn });
  expect(started.status).toBe(202);
  const page = await b.until("the page's test of the rule", async () => {
    const read = await b.page<JsonObject>("GET", `/api/v1/answers/${started.body.answer}`);
    return read.status === 202 ? null : read;
  });
  expect(page.status).toBe(200);

  const tested = await offer.call("rule_test", { rule: RULE, turn });
  expect(tested?.error).toBeUndefined();
  expect(held(tested)).toEqual({ chat: CHAT, test: page.body });
  const fired = page.body.fired === true;
  expect(linesOf(tested)).toEqual([fired ? `${RULE} would have fired on turn ${turn}; what matched is in the data.` : `${RULE} would not have fired on turn ${turn}.`]);
  expect(receiptOf(tested)).toBeUndefined();

  for (const [args, why] of [
    [{ rule: RULE, turn: "no-such-turn" }, `Chat ${CHAT} has no turn no-such-turn.`],
    [{ rule: "no-such-rule", turn }, "no-such-rule"],
  ] as const) {
    const refused = await offer.call("rule_test", args);
    expect({ args, error: refused?.error }).toEqual({ args, error: true });
    expect(linesOf(refused)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
    expect(linesOf(refused)[0]).toContain(why);
  }

  // A turn joined to another is answered, as the page's route answers it, with the turn it joined.
  await b.app.writes.run(() => void b.turns.store.db.run("UPDATE turn SET joined = ? WHERE id = ?", ["turn-elsewhere", turn]));
  const joined = await offer.call("rule_test", { rule: RULE, turn });
  expect(joined?.error).toBe(true);
  expect(linesOf(joined)).toEqual([`Turn ${turn} was joined to turn turn-elsewhere: test the rule against turn turn-elsewhere.`]);
  expect(held(joined)).toEqual({ turn, joined: "turn-elsewhere" });
});

test("rule_switch switches a rule on and off at the chat's level and the global one as the page's route does, and says whether it is in force", async () => {
  const b = await bed();
  const chat = await talkOffer(b, TALK_OF_CHAT);
  const none = await talkOffer(b, TALK_OF_NONE);
  const row = async (at: string | null) => (await pageRules(b, at)).find((r) => r.name === RULE);
  expect(await row(CHAT)).toMatchObject({ inForce: true });

  // This chat's level (the thread's chat and level are the defaults): off here, and in force for no other chat.
  const off = await chat.call("rule_switch", { rule: RULE, on: false });
  expect(off?.error).toBeUndefined();
  expect(linesOf(off)).toEqual([`${RULE} is switched off at the chat level.`]);
  expect(await row(CHAT)).toMatchObject({ inForce: false, why: "off" });
  expect(await row(null)).toMatchObject({ inForce: true });
  expect(held(off)).toMatchObject({ level: "chat", chat: CHAT, rule: { name: RULE, inForce: false, why: "off" } });
  expect(receiptOf(off)).toEqual({ changed: [`chat:rules/${RULE}`], changes: [] });
  const on = await chat.call("rule_switch", { rule: RULE, on: true });
  expect(linesOf(on)).toEqual([`${RULE} is switched on at the chat level.`]);
  expect(await row(CHAT)).toMatchObject({ inForce: true });

  // The global level, from a talk of no chat: off for every chat; switching it on at the chat's level leaves it off, and says why.
  const global = await none.call("rule_switch", { rule: RULE, on: false });
  expect(global?.error).toBeUndefined();
  expect(linesOf(global)).toEqual([`${RULE} is switched off at the global level.`]);
  expect(await row(null)).toMatchObject({ inForce: false, why: "off" });
  expect(await row(CHAT)).toMatchObject({ inForce: false, why: "off" });
  expect(receiptOf(global)).toEqual({ changed: [`global:rules/${RULE}`], changes: [] });
  const stays = await chat.call("rule_switch", { rule: RULE, on: true });
  expect(linesOf(stays)).toEqual([`${RULE} is switched on at the chat level.`, `${RULE} is still not in force: off.`]);
  expect((await none.call("rule_switch", { rule: RULE, on: true }))?.error).toBeUndefined();
  expect(await row(null)).toMatchObject({ inForce: true });

  // What the page's route refuses is refused in its words, and the levels a rule is not switched at are said.
  const example = (await pageRules(b, null)).find((r) => r.why === "example")?.name ?? "";
  expect(example).not.toBe("");
  for (const [args, said] of [
    [{ rule: example, on: true }, `${example} is an example, never in force`],
    [{ rule: "no-such-rule", on: false }, "No rule is named no-such-rule."],
  ] as const) {
    const refused = await none.call("rule_switch", args);
    expect({ args, error: refused?.error }).toEqual({ args, error: true });
    expect(linesOf(refused)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
    expect(linesOf(refused)[0]).toContain(said);
  }
  for (const level of ["character", "shipped"]) {
    const wrong = await chat.call("rule_switch", { rule: RULE, on: false, level });
    expect(wrong?.error).toBe(true);
    expect(linesOf(wrong)).toEqual([`A rule is switched at the chat's level or the global one, not the ${level} level: name the level chat or global.`]);
  }
  const needs = await none.call("rule_switch", { rule: RULE, on: false, level: "chat" });
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("rule_switch works on a chat");
  expect(await row(null)).toMatchObject({ inForce: true });
  expect(await row(CHAT)).toMatchObject({ inForce: true });
});
